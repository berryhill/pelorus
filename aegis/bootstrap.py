#!/usr/bin/env python3
"""Idempotent bootstrap & runner for pure-primitive Pelorus Intake & Implementation on Aegis (silas-workstation:8444).

Zero custom loop scripts — uses 100% built-in Aegis v8 primitives (`github.issue.read.v1`,
`github.issue.has_comment.v1`, `github.issue.comment.v1`, `repo.*`, `model.advice.v1`,
`decision.rubric.v1`, `github.branch.push_pr.v1`, `github.ci.watch.v1`, `github.pr.merge.v1`)
and deterministic `not_contains` Trigger routing.

Prerequisites (bash on silas-workstation):
  eval "$(/home/silas/.local/bin/aegis --config /home/silas/.aegis/aegis.yaml auth login)"
  python3 aegis/bootstrap.py --activate-triggers

Prerequisites (fish on silas-workstation):
  set -gx AEGIS_PRINCIPAL_SESSION (/home/silas/.local/bin/aegis --config /home/silas/.aegis/aegis.yaml auth login | string replace -r '^export AEGIS_PRINCIPAL_SESSION=' '')
  python3 aegis/bootstrap.py --activate-triggers
"""
import argparse
import json
import os
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

AEGIS_DIR = Path(__file__).resolve().parent

CHARTER_FILES = [
    "ch-pelorus-intake.json",
    "ch-pelorus-implementer.json",
    "ch-pelorus-verifier.json",
    "ch-pelorus-auditor.json",
    "ch-pelorus-deliverer.json",
]

LOOP_FILES = [
    "loop-pelorus-issue-intake.json",
    "loop-pelorus-repo-implement.json",
    "loop-pelorus-repo-verify.json",
    "loop-pelorus-repo-audit.json",
    "loop-pelorus-pr-deliver.json",
]

IMPLEMENT_GRAPH_FILE = "graph-pelorus-implementation.v1.json"
CONNECTOR_FILE = "cn-pelorus-github-poll.json"
INTAKE_TRIGGER_FILE = "tr-pelorus-intake.json"
IMPLEMENT_TRIGGER_FILE = "tr-pelorus-implement.json"
RUNTIME_FILE = "rt-nokey-deterministic.json"

DEFAULT_CONTEXT_FILES = ["package.json", "tsconfig.json", "vite.config.ts", "README.md"]
DEFAULT_WRITABLE_PREFIXES = [
    "src/",
    "server/",
    "tests/",
    "helm/",
    "index.html",
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
    "Dockerfile",
    "README.md",
]
DEFAULT_CHECK_COMMANDS = [
    ["pnpm", "install", "--frozen-lockfile"],
    ["pnpm", "typecheck"],
    ["pnpm", "test"],
    ["pnpm", "build"],
]


class AegisCLI:
    def __init__(self, aegis_bin: str, config: str, target: str, pace_s: float = 0.45):
        self.base = [aegis_bin, "--config", config, "--target", target]
        self.pace_s = pace_s
        self.last_call = 0.0

    def run_json(self, args: list[str], allow_fail: bool = False, timeout: int = 180) -> tuple[int, dict | list | str]:
        for attempt in range(6):
            wait = self.pace_s - (time.monotonic() - self.last_call)
            if wait > 0:
                time.sleep(wait)
            self.last_call = time.monotonic()
            res = subprocess.run(self.base + args, capture_output=True, text=True, timeout=timeout)
            out = (res.stdout or "").strip()
            err = (res.stderr or "").strip()
            if res.returncode != 0 and ("429" in err or "Too Many Requests" in err or "429" in out):
                time.sleep(1.5 * (attempt + 1))
                continue
            if res.returncode != 0:
                if allow_fail:
                    return res.returncode, err or out
                raise RuntimeError(f"aegis {' '.join(args)} failed (exit {res.returncode}): {err or out}")
            if not out:
                return 0, {}
            try:
                return 0, json.loads(out)
            except json.JSONDecodeError:
                return 0, out
        raise RuntimeError(f"aegis {' '.join(args)} repeatedly rate-limited (429)")


def write_tmp(tmp_dir: Path, name: str, data: dict) -> str:
    p = tmp_dir / name
    p.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    os.chmod(p, 0o600)
    return str(p)


def unwrap_rev(obj: dict) -> dict:
    rev = obj.get("revision")
    return rev if isinstance(rev, dict) else obj


def extract_rev_ref(resp: dict, id_key: str) -> dict:
    rev = unwrap_rev(resp)
    return {
        "schema_version": "aegis.reference.revision.v1",
        "id": rev[id_key],
        "revision": rev["revision"],
        "digest": rev["digest"],
    }


def detect_github_identity(override: str) -> str:
    if override:
        return override
    gh = shutil.which("gh")
    if gh:
        res = subprocess.run([gh, "api", "user", "--jq", ".login"], capture_output=True, text=True, timeout=15)
        login = (res.stdout or "").strip()
        if res.returncode == 0 and login:
            return f"gh:{login}"
    return "gh:silaswester"


def discover_loop_publisher_agent(cli: AegisCLI, override: str) -> str:
    if override:
        return override
    rc, agents = cli.run_json(["agents", "list"], allow_fail=True)
    if rc != 0:
        raise RuntimeError(f"failed to list agents: {agents}")
    items = agents if isinstance(agents, list) else agents.get("agents", agents.get("items", []))
    fallback = ""
    for item in items:
        rev = unwrap_rev(item)
        aid = rev.get("agent_id", item.get("agent_id", ""))
        lc = rev.get("lifecycle", item.get("lifecycle", ""))
        kind = rev.get("kind", item.get("kind", ""))
        if not aid or lc != "enabled":
            continue
        if kind != "external":
            return aid
        if not fallback:
            fallback = aid
    if fallback:
        return fallback
    raise RuntimeError("No enabled Agent found via `aegis agents list`. Pass --agent-id explicitly.")


def discover_poll_secret_binding(cli: AegisCLI, args: argparse.Namespace) -> dict:
    if args.poll_secret_scope:
        return {
            "agent_id": args.poll_secret_agent,
            "stanza_id": args.poll_secret_stanza,
            "deployment_id": args.poll_secret_deployment,
            "scope": args.poll_secret_scope,
        }
    rc, conn_list = cli.run_json(["connectors", "list"], allow_fail=True)
    if rc == 0:
        items = conn_list if isinstance(conn_list, list) else conn_list.get("connectors", conn_list.get("items", []))
        preferred_id = args.copy_secret_binding_from.strip()
        fallback_binding = None
        for item in items:
            rev = unwrap_rev(item)
            if rev.get("provider") != "github.poll.v1":
                continue
            sb = rev.get("secret_binding")
            if not isinstance(sb, dict) or not sb.get("scope"):
                continue
            if preferred_id and rev.get("connector_id") == preferred_id:
                print(f"[ok] reusing github.poll.v1 secret_binding from {preferred_id}: scope={sb.get('scope')}")
                return sb
            if not preferred_id and not fallback_binding:
                fallback_binding = (rev.get("connector_id"), sb)
        if fallback_binding:
            print(f"[ok] auto-discovered github.poll.v1 secret_binding from {fallback_binding[0]}: scope={fallback_binding[1].get('scope')}")
            return fallback_binding[1]
    raise RuntimeError(
        "Could not auto-discover a github.poll.v1 secret_binding from existing Connectors. "
        "Pass --poll-secret-agent/--poll-secret-stanza/--poll-secret-deployment/--poll-secret-scope "
        "(matching a bbolt secret bound to api.github.com)."
    )


def publish_and_bind_trigger(
    cli: AegisCLI,
    tmp: Path,
    trigger_file: str,
    conn_ref: dict,
    target_kind: str,
    target_ref: dict,
    charter_ref: dict,
    stanza_id: str,
    runtime_id: str,
    lane: str,
    assignee: str,
    github_identity: str,
    delivery_target: str,
    max_per_hour: int,
) -> None:
    t_payload = json.loads((AEGIS_DIR / trigger_file).read_text(encoding="utf-8"))
    rev = t_payload["revision"]
    tid = rev["trigger_id"]
    want_rev = int(rev["revision"])
    rev["connector"] = conn_ref

    for step in rev.get("steps", []):
        if step.get("kind") == "condition.match.v1":
            for cond in step.get("conditions", []):
                if cond.get("field") == "assignees":
                    cond["value"] = assignee
        elif step.get("kind") == "map.outputs.v1":
            for m in step.get("output_mappings", []):
                if m.get("port_id") == "github_identity":
                    m["literal"] = github_identity
                elif m.get("port_id") == "delivery_target":
                    m["literal"] = delivery_target

    vp = write_tmp(tmp, f"validate-{trigger_file}", rev)
    cli.run_json(["triggers", "validate", vp])
    tp = write_tmp(tmp, trigger_file, t_payload)

    rc_show, t_existing = cli.run_json(["triggers", "show", tid, str(want_rev)], allow_fail=True)
    if rc_show == 0 and isinstance(t_existing, dict):
        trig_ref = extract_rev_ref(t_existing, "trigger_id")
        print(f"[ok] trigger {tid} existing rev={trig_ref['revision']} {trig_ref['digest'][:19]}")
    else:
        if want_rev > 1:
            _, t_prev = cli.run_json(["triggers", "show", tid, str(want_rev - 1)])
            t_prev_ref = extract_rev_ref(t_prev, "trigger_id")
            rev["previous_digest"] = t_prev_ref["digest"]
            tp = write_tmp(tmp, trigger_file, t_payload)
        _, t_resp = cli.run_json(["triggers", "publish", tp])
        trig_ref = extract_rev_ref(t_resp, "trigger_id")
        print(f"[ok] published trigger {tid} rev={trig_ref['revision']} {trig_ref['digest'][:19]}")

    _, t_list = cli.run_json(["triggers", "list"])
    already_bound = None
    stale_bindings = []
    target_key = "loop" if target_kind == "loop" else "graph"
    t_items = t_list if isinstance(t_list, list) else t_list.get("triggers", t_list.get("items", []))
    for tv in t_items:
        t_rev = unwrap_rev(tv)
        if t_rev.get("trigger_id") != tid:
            continue
        for act in tv.get("activations", []) or []:
            if act.get("state") != "enabled":
                continue
            grant = act.get("grant", {})
            bound_target = grant.get(target_key) or {}
            if (
                bound_target.get("id") == target_ref["id"]
                and bound_target.get("digest") == target_ref["digest"]
                and grant.get("trigger", {}).get("digest") == trig_ref["digest"]
            ):
                already_bound = act
            elif bound_target.get("id") == target_ref["id"]:
                stale_bindings.append(act.get("binding_id"))

    for old_bid in stale_bindings:
        if old_bid:
            cli.run_json(["triggers", "disable", old_bid], allow_fail=True)
            print(f"[ok] disabled stale trigger binding {old_bid}")

    if already_bound:
        print(f"[ok] trigger {tid} -> {target_kind}:{target_ref['id']} already enabled: binding_id={already_bound.get('binding_id')}")
        return

    act_t: dict = {
        "target_kind": target_kind,
        "trigger_id": trig_ref["id"],
        "trigger_revision": trig_ref["revision"],
        "trigger_digest": trig_ref["digest"],
        "connector": conn_ref,
        "charter_id": charter_ref["id"],
        "charter_revision": charter_ref["revision"],
        "stanza_id": stanza_id,
        "runtime_id": runtime_id,
        "lane": lane,
        "ttl": "never",
        "max_invocations_per_hour": max_per_hour,
    }
    if target_kind == "loop":
        act_t["loop_id"] = target_ref["id"]
        act_t["loop_revision"] = target_ref["revision"]
        act_t["loop_digest"] = target_ref["digest"]
    else:
        act_t["graph_id"] = target_ref["id"]
        act_t["graph_revision"] = target_ref["revision"]
        act_t["graph_digest"] = target_ref["digest"]

    _, bind_resp = cli.run_json(["triggers", "activate", write_tmp(tmp, f"act-{tid}.json", act_t)])
    bid = bind_resp.get("binding_id") if isinstance(bind_resp, dict) else bind_resp
    print(f"[ok] activated trigger {tid} -> {target_kind}:{target_ref['id']}: binding_id={bid}")


def main() -> int:
    ap = argparse.ArgumentParser(description="Bootstrap pure-primitive Pelorus Intake & Implementation on Aegis.")
    ap.add_argument("--aegis-bin", default="/home/silas/.local/bin/aegis")
    ap.add_argument("--config", default="/home/silas/.aegis/aegis.yaml")
    ap.add_argument("--target", default="https://silas-workstation.taild7c550.ts.net:8444")
    ap.add_argument("--antigravity-runtime", default="rt-antigravity")
    ap.add_argument("--nokey-runtime", default="rt-nokey-deterministic")
    ap.add_argument("--agent-id", default="", help="Enabled Agent ID used for Loop publication provenance")
    ap.add_argument("--assignee", default="berryhill", help="GitHub username assignment filter")
    ap.add_argument("--github-identity", default="", help="Aegis github_identity (e.g. gh:silaswester or cred:github-pelorus; auto-detected from gh if omitted)")
    ap.add_argument("--delivery-target", choices=("protected_merge", "no_merge"), default="protected_merge")
    ap.add_argument("--poll-interval-seconds", type=int, default=30)
    ap.add_argument("--copy-secret-binding-from", default="", help="Existing github.poll.v1 connector_id whose secret_binding to reuse")
    ap.add_argument("--poll-secret-agent", default="principal")
    ap.add_argument("--poll-secret-stanza", default="operator")
    ap.add_argument("--poll-secret-deployment", default="local")
    ap.add_argument("--poll-secret-scope", default="", help="Explicit bbolt secret_binding scope for api.github.com")
    ap.add_argument("--activate-triggers", action="store_true", help="Publish/enable cn-pelorus-github-poll and activate tr-pelorus-intake + tr-pelorus-implement")
    ap.add_argument("--run-implement", default="", help="Submit and process one immediate manual pelorus-implementation-v1 run for this GitHub issue URL")
    ap.add_argument("--submit-only", action="store_true", help="With --run-implement, enqueue without blocking on `aegis queue process`")
    args = ap.parse_args()

    github_identity = detect_github_identity(args.github_identity)
    print(f"[ok] using github_identity={github_identity}, assignee={args.assignee}, delivery_target={args.delivery_target}")

    cli = AegisCLI(args.aegis_bin, args.config, args.target)

    with tempfile.TemporaryDirectory(prefix="pelorus-aegis-boot-") as td:
        tmp = Path(td)

        # 1. Ensure no-key Runtime exists & is enabled.
        _, rt_list = cli.run_json(["runtimes", "list"])
        existing_rts = {}
        items = rt_list if isinstance(rt_list, list) else rt_list.get("runtimes", rt_list.get("items", []))
        for r in items:
            rev = unwrap_rev(r)
            if "runtime_id" in rev:
                existing_rts[rev["runtime_id"]] = r

        if args.nokey_runtime not in existing_rts:
            rt_payload = json.loads((AEGIS_DIR / RUNTIME_FILE).read_text(encoding="utf-8"))
            rt_payload["revision"]["runtime_id"] = args.nokey_runtime
            cli.run_json(["runtimes", "create", write_tmp(tmp, RUNTIME_FILE, rt_payload)])
            cli.run_json(["runtimes", "enable", args.nokey_runtime, "--reason", "enable deterministic no-key runtime"], allow_fail=True)
            print(f"[ok] registered & enabled runtime {args.nokey_runtime}")
        else:
            lc = existing_rts[args.nokey_runtime].get("lifecycle", {})
            state = lc.get("state", "") if isinstance(lc, dict) else str(lc)
            if state != "enabled":
                cli.run_json(["runtimes", "enable", args.nokey_runtime, "--reason", "enable deterministic no-key runtime"], allow_fail=True)
            print(f"[ok] runtime {args.nokey_runtime} ready (prev_state={state or 'present'})")

        # 2. Publish & activate all 5 standalone Charters v2.
        charter_refs: dict[str, dict] = {}
        for fn in CHARTER_FILES:
            payload = json.loads((AEGIS_DIR / fn).read_text(encoding="utf-8"))
            cid = payload["revision"]["charter_id"]
            for st in payload["revision"]["stanzas"]:
                for ar in st["allowed_runtimes"]:
                    if ar["runtime_id"] == "rt-nokey-deterministic":
                        ar["runtime_id"] = args.nokey_runtime
                    elif ar["runtime_id"] == "rt-antigravity":
                        ar["runtime_id"] = args.antigravity_runtime
            p = write_tmp(tmp, fn, payload)
            rc, resp = cli.run_json(["charters", "publish", p], allow_fail=True)
            if rc != 0:
                _, show = cli.run_json(["charters", "show", cid])
                charter_refs[cid] = extract_rev_ref(show, "charter_id")
                cli.run_json(["charters", "activate", cid, "--revision", str(charter_refs[cid]["revision"]), "--reason", "ensure charter active"], allow_fail=True)
                print(f"[ok] charter {cid} existing rev={charter_refs[cid]['revision']} {charter_refs[cid]['digest'][:19]}")
            else:
                charter_refs[cid] = extract_rev_ref(resp, "charter_id")
                cli.run_json(["charters", "activate", cid, "--revision", str(charter_refs[cid]["revision"]), "--reason", "activate charter v2"], allow_fail=True)
                print(f"[ok] published & active charter {cid} rev={charter_refs[cid]['revision']} {charter_refs[cid]['digest'][:19]}")

        # 3. Publish & activate all 5 pure-primitive Loops v8.
        loop_agent_id = discover_loop_publisher_agent(cli, args.agent_id)
        print(f"[ok] using enabled Agent {loop_agent_id} for Loop publication provenance")

        loop_refs: dict[str, dict] = {}
        for fn in LOOP_FILES:
            payload = json.loads((AEGIS_DIR / fn).read_text(encoding="utf-8"))
            lid = payload["revision"]["loop_id"]
            want_rev = int(payload["revision"]["revision"])
            payload["agent_id"] = loop_agent_id

            rc_show, existing_view = cli.run_json(["loops", "show", lid, str(want_rev)], allow_fail=True)
            if rc_show == 0 and isinstance(existing_view, dict):
                loop_refs[lid] = extract_rev_ref(existing_view, "loop_id")
                print(f"[ok] loop {lid} existing rev={loop_refs[lid]['revision']} {loop_refs[lid]['digest'][:19]}")
            else:
                if want_rev > 1:
                    _, prev_view = cli.run_json(["loops", "show", lid, str(want_rev - 1)])
                    prev_ref = extract_rev_ref(prev_view, "loop_id")
                    payload["expected_previous_digest"] = prev_ref["digest"]
                    payload["revision"]["previous_digest"] = prev_ref["digest"]
                _, resp = cli.run_json(["loops", "publish", write_tmp(tmp, fn, payload)])
                loop_refs[lid] = extract_rev_ref(resp, "loop_id")
                print(f"[ok] published loop {lid} rev={loop_refs[lid]['revision']} {loop_refs[lid]['digest'][:19]}")

            _, cur_view = cli.run_json(["loops", "show", lid, str(want_rev)])
            lc_obj = cur_view.get("lifecycle", {}) if isinstance(cur_view, dict) else {}
            history = (cur_view.get("lifecycle_history") or cur_view.get("history") or []) if isinstance(cur_view, dict) else []
            already_active = (
                isinstance(lc_obj, dict)
                and lc_obj.get("state") == "active"
                and lc_obj.get("active_digest") == loop_refs[lid]["digest"]
            )
            prev_lc_digest = str(history[-1].get("digest", "")) if isinstance(history, list) and history else ""
            if not already_active:
                act = {
                    "agent_id": loop_agent_id,
                    "loop": loop_refs[lid],
                    "state": "active",
                    "event_id": f"act-{lid}-r{loop_refs[lid]['revision']}",
                }
                if prev_lc_digest:
                    act["expected_previous_digest"] = prev_lc_digest
                cli.run_json(["loops", "activate", lid, write_tmp(tmp, f"act-{lid}.json", act)])
                print(f"[ok] activated loop {lid} rev={loop_refs[lid]['revision']}")

        # 4. Pin exact digests into pelorus-implementation-v1 Graph v2, publish, and activate.
        g_payload = json.loads((AEGIS_DIR / IMPLEMENT_GRAPH_FILE).read_text(encoding="utf-8"))
        g_payload.pop("agent_id", None)
        gid = g_payload["revision"]["graph_id"]
        want_g_rev = int(g_payload["revision"]["revision"])
        for node in g_payload["revision"]["nodes"]:
            node["loop"] = loop_refs[node["loop"]["id"]]
            node["charter"] = charter_refs[node["charter"]["id"]]
            if node["runtime_id"] == "rt-nokey-deterministic":
                node["runtime_id"] = args.nokey_runtime
            elif node["runtime_id"] == "rt-antigravity":
                node["runtime_id"] = args.antigravity_runtime

        rc_gshow, g_existing = cli.run_json(["graphs", "show", gid, str(want_g_rev)], allow_fail=True)
        if rc_gshow == 0 and isinstance(g_existing, dict):
            implement_graph_ref = extract_rev_ref(g_existing, "graph_id")
            print(f"[ok] graph {gid} existing rev={implement_graph_ref['revision']} {implement_graph_ref['digest'][:19]}")
        else:
            if want_g_rev > 1:
                _, g_prev = cli.run_json(["graphs", "show", gid, str(want_g_rev - 1)])
                g_prev_ref = extract_rev_ref(g_prev, "graph_id")
                g_payload["expected_previous_digest"] = g_prev_ref["digest"]
                g_payload["revision"]["previous_digest"] = g_prev_ref["digest"]
            _, g_resp = cli.run_json(["graphs", "publish", write_tmp(tmp, IMPLEMENT_GRAPH_FILE, g_payload)])
            implement_graph_ref = extract_rev_ref(g_resp, "graph_id")
            print(f"[ok] published graph {gid} rev={implement_graph_ref['revision']} {implement_graph_ref['digest'][:19]}")

        cli.run_json(
            ["graphs", "activate", gid, str(implement_graph_ref["revision"]), "--digest", implement_graph_ref["digest"], "--reason", f"activate {gid} r{implement_graph_ref['revision']}"],
            allow_fail=True,
        )
        print(f"[ok] active graph {gid} rev={implement_graph_ref['revision']} {implement_graph_ref['digest'][:19]}")

        # 5. Optionally publish/enable GitHub Polling Connector and activate both Triggers.
        if args.activate_triggers:
            secret_binding = discover_poll_secret_binding(cli, args)
            c_payload = json.loads((AEGIS_DIR / CONNECTOR_FILE).read_text(encoding="utf-8"))
            c_rev = c_payload["revision"]
            cid = c_rev["connector_id"]
            want_c_rev = int(c_rev["revision"])
            c_rev["secret_binding"] = secret_binding
            c_rev["poll"]["assignee_filter"] = args.assignee
            c_rev["poll"]["interval_seconds"] = args.poll_interval_seconds

            rc_cshow, c_existing = cli.run_json(["connectors", "show", cid, str(want_c_rev)], allow_fail=True)
            if rc_cshow == 0 and isinstance(c_existing, dict):
                conn_ref = extract_rev_ref(c_existing, "connector_id")
                print(f"[ok] connector {cid} existing rev={conn_ref['revision']} {conn_ref['digest'][:19]}")
            else:
                if want_c_rev > 1:
                    _, c_prev = cli.run_json(["connectors", "show", cid, str(want_c_rev - 1)])
                    c_prev_ref = extract_rev_ref(c_prev, "connector_id")
                    c_rev["previous_digest"] = c_prev_ref["digest"]
                _, c_resp = cli.run_json(["connectors", "publish", write_tmp(tmp, CONNECTOR_FILE, c_payload)])
                conn_ref = extract_rev_ref(c_resp, "connector_id")
                print(f"[ok] published connector {cid} rev={conn_ref['revision']} {conn_ref['digest'][:19]}")

            cli.run_json(["connectors", "enable", cid], allow_fail=True)
            print(f"[ok] enabled connector {cid}")

            # Intake-only Trigger -> standalone Loop `pelorus-issue-intake`
            publish_and_bind_trigger(
                cli=cli,
                tmp=tmp,
                trigger_file=INTAKE_TRIGGER_FILE,
                conn_ref=conn_ref,
                target_kind="loop",
                target_ref=loop_refs["pelorus-issue-intake"],
                charter_ref=charter_refs["ch-pelorus-intake"],
                stanza_id="intake",
                runtime_id=args.antigravity_runtime,
                lane="neon-medium",
                assignee=args.assignee,
                github_identity=github_identity,
                delivery_target=args.delivery_target,
                max_per_hour=30,
            )

            # Implement Trigger -> 5-node Graph `pelorus-implementation-v1` (intakes first if missing!)
            publish_and_bind_trigger(
                cli=cli,
                tmp=tmp,
                trigger_file=IMPLEMENT_TRIGGER_FILE,
                conn_ref=conn_ref,
                target_kind="graph",
                target_ref=implement_graph_ref,
                charter_ref=charter_refs["ch-pelorus-intake"],
                stanza_id="intake",
                runtime_id=args.antigravity_runtime,
                lane="neon-medium",
                assignee=args.assignee,
                github_identity=github_identity,
                delivery_target=args.delivery_target,
                max_per_hour=20,
            )

        # 6. Optional manual immediate implementation run (--run-implement).
        if args.run_implement:
            ts = int(time.time())
            qi_id = f"qi-pelorus-impl-{ts}"
            sub = {
                "submission_id": f"sub-pelorus-impl-{ts}",
                "queue_item_id": qi_id,
                "graph_run_id": f"grun-pelorus-impl-{ts}",
                "snapshot_id": f"snap-pelorus-impl-{ts}",
                "transition_id": f"tr-init-pelorus-impl-{ts}",
                "rejection_id": f"rej-pelorus-impl-{ts}",
                "idempotency_key": f"manual-pelorus-impl-{ts}",
                "graph": implement_graph_ref,
                "max_attempts": 1,
                "inputs": [
                    {"port_id": "github_issue_url", "type": "string", "value": args.run_implement},
                    {"port_id": "repository", "type": "string", "value": "berryhill/pelorus"},
                    {"port_id": "base_branch", "type": "string", "value": "main"},
                    {"port_id": "github_identity", "type": "string", "value": github_identity},
                    {"port_id": "delivery_target", "type": "string", "value": args.delivery_target},
                    {"port_id": "context_files", "type": "array", "value": DEFAULT_CONTEXT_FILES},
                    {"port_id": "writable_prefixes", "type": "array", "value": DEFAULT_WRITABLE_PREFIXES},
                    {"port_id": "check_commands", "type": "array", "value": DEFAULT_CHECK_COMMANDS},
                ],
            }
            _, sub_resp = cli.run_json(["graphs", "submit", write_tmp(tmp, "submit-impl.json", sub)])
            print(f"[ok] submitted manual pelorus-implementation-v1 run: queue_item_id={qi_id}")
            if isinstance(sub_resp, dict) and sub_resp.get("rejected"):
                raise RuntimeError(f"implementation graph submission rejected: {json.dumps(sub_resp, indent=2)}")
            if not args.submit_only:
                proc = {"queue_item_id": qi_id, "lease_duration": 1800_000_000_000}
                _, proc_resp = cli.run_json(["queue", "process", write_tmp(tmp, "process-impl.json", proc)], timeout=1800)
                print(json.dumps(proc_resp.get("disposition", proc_resp) if isinstance(proc_resp, dict) else proc_resp, indent=2))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
