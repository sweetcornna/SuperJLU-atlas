"""v1 Python 核心对模拟器的驱动：login / sync / query / e2e / ui。输出最后一行 "RESULT {json}"。

用法（由 bench/v1.mjs 调起，环境变量见 harness.py）：
  uv run --frozen --extra captcha python bench/v1/driver.py login --route direct
  uv run --frozen --extra captcha python bench/v1/driver.py sync
"""
import harness  # noqa: F401  必须最先导入
import argparse
import json
import os
import sys
import time

H = harness
p = argparse.ArgumentParser()
p.add_argument("cmd", choices=["login", "sync", "query", "e2e", "ui", "probe", "recalc"])
p.add_argument("--route", default="direct", choices=["direct", "webvpn"])
p.add_argument("--user", default="simstu")
p.add_argument("--password", default="Sim-Passw0rd!")
p.add_argument("--port", type=int, default=0)
p.add_argument("--repeat", type=int, default=1)
p.add_argument("--demo", action="store_true")
args = p.parse_args()

from jlu_toolkit import jwxt, webvpn  # noqa: E402

H.assert_isolated()


def snap():
    s = H.control("stats")
    return {"t": time.perf_counter(), "req": H.COUNTS["requests"], "conn": H.COUNTS["connections"], "sim": s["requests"]}


def delta(a, b, sim=True):
    out = {"ms": round((b["t"] - a["t"]) * 1000, 1), "requests": b["req"] - a["req"], "connections": b["conn"] - a["conn"]}
    if sim:
        out["sim_requests"] = b["sim"] - a["sim"]
    return out


def do_login(route: str) -> dict:
    flow = webvpn.login_flow() if route == "webvpn" else webvpn.direct_login_flow()
    phases = {}
    s0 = snap()
    r1 = flow.start(args.user, args.password, remember=False)
    s1 = snap()
    phases["password"] = delta(s0, s1)
    if r1.get("step") == "success":
        return {"route": route, "two_factor": False, "phases": phases, "total": delta(s0, s1), "result": r1}
    assert r1.get("step") == "need_second_factor", r1
    # 统计验证码尝试次数：包一层 download_captcha
    tries = {"n": 0}
    orig = jwxt.JwxtClient.download_captcha

    def counted(self, *a, **k):
        tries["n"] += 1
        return orig(self, *a, **k)
    jwxt.JwxtClient.download_captcha = counted
    s2 = snap()
    r2 = flow.send_code()
    s3 = snap()
    jwxt.JwxtClient.download_captcha = orig
    phases["send_code"] = {**delta(s2, s3), "captcha_attempts": tries["n"]}
    assert r2.get("step") == "code_sent", r2
    code = H.control("wechat-code?username=" + args.user)["code"]   # 控制面，不计入耗时
    s4 = snap()
    r3 = flow.verify("", code)
    s5 = snap()
    phases["verify"] = delta(s4, s5)
    assert r3.get("step") == "success", r3
    total = {k: phases["password"][k] + phases["send_code"][k] + phases["verify"][k] for k in ("ms", "requests", "connections", "sim_requests")}
    total["ms"] = round(total["ms"], 1)
    return {"route": route, "two_factor": True, "phases": phases, "total": total, "result": {k: v for k, v in r3.items() if k in ("step", "mode", "jwxt_ready", "warning")}}


def do_sync() -> dict:
    from jlu_toolkit import academic, meta, sync, ui
    store = ui.Store(ui.data_dir())
    mods = {}

    def wrap(owner, name, label):
        fn = getattr(owner, name)

        def w(*a, **k):
            a0 = snap()
            try:
                return fn(*a, **k)
            finally:
                b0 = snap()
                prev = mods.get(label)
                d = delta(a0, b0)
                mods[label] = {k2: round(prev[k2] + d[k2], 1) for k2 in d} if prev else d
        setattr(owner, name, w)
        return fn
    origs = [
        (jwxt.JwxtClient, "current_semester", wrap(jwxt.JwxtClient, "current_semester", "term")),
        (jwxt.JwxtClient, "fetch_schedule", wrap(jwxt.JwxtClient, "fetch_schedule", "schedule")),
        (jwxt.JwxtClient, "fetch_grades", wrap(jwxt.JwxtClient, "fetch_grades", "grades")),
        (jwxt.JwxtClient, "fetch_exams", wrap(jwxt.JwxtClient, "fetch_exams", "exams")),
        (meta, "fetch_calendar", wrap(meta, "fetch_calendar", "calendar")),
        (meta, "fetch_periods", wrap(meta, "fetch_periods", "periods")),
        (meta, "fetch_official_gpa", wrap(meta, "fetch_official_gpa", "official_gpa")),
        (academic.Sync, "completion", wrap(academic.Sync, "completion", "completion")),
        (academic.Sync, "curriculum", wrap(academic.Sync, "curriculum", "plan_courses")),
        (sync, "_sync_adjustments", wrap(sync, "_sync_adjustments", "schedule_adjustments")),
        (sync, "_sync_oa_notices", wrap(sync, "_sync_oa_notices", "oa_notices")),
    ]
    s0 = snap()
    err = None
    try:
        result = ui.refresh_from_jwxt(store)
    except Exception as e:  # noqa: BLE001
        result, err = getattr(e, "partial", None), f"{type(e).__name__}: {e}"
    s1 = snap()
    # current_semester 在 fetch_official_gpa 等内部也会被调用：term 只记 sync_all 开头那次之外的累计，这里如实保留累计值
    for owner, name, fn in origs:
        setattr(owner, name, fn)
    files = sorted(os.listdir(store.root))
    counts = {}
    try:
        counts = {"courses": len({c.name for c in store.courses()}), "grades": len(store.grades())}
    except Exception as e:  # noqa: BLE001
        counts = {"error": str(e)}
    return {"total": delta(s0, s1), "modules": mods, "result": result, "error": err, "files": files, "counts": counts}


def do_query() -> dict:
    from jlu_toolkit import core, grade_calculator, rooms, ui
    store = ui.Store(ui.data_dir())
    out = {}
    grades = store.grades()

    def timeit(fn, n=200):
        fn()
        t = time.perf_counter()
        for _ in range(n):
            fn()
        return round((time.perf_counter() - t) * 1000 / n, 4)
    out["gpa_core_ms"] = timeit(lambda: core.gpa(grades))
    out["grades"] = len(grades)
    data = ui.Store(ui.data_dir())
    out["api_data_ms"] = timeit(lambda: data.snapshot(), 20)
    out["api_data_bytes"] = len(json.dumps(data.snapshot(), ensure_ascii=False).encode("utf-8"))
    # 空教室：冷（无 profile/meta 缓存）、热（profile 已缓存）、再一次
    for f in ("rooms_profile.json", "rooms_meta.json"):
        try:
            os.remove(store.p(f))
        except OSError:
            pass
    body = {"date": "2026-12-08", "start": 3, "end": 4, "campus": "02"}
    rr = {}
    for label in ("cold", "warm", "warm2"):
        a = snap()
        try:
            res = ui.rooms_api(store, dict(body))
            n = len(res.get("rooms") or [])
            e = None
        except Exception as ex:  # noqa: BLE001
            n, e = 0, f"{type(ex).__name__}: {ex}"
        b = snap()
        rr[label] = {**delta(a, b), "rooms": n, **({"error": e} if e else {})}
    out["rooms"] = rr
    # 通知搜索（本地缓存过滤）
    out["notice_search_ms"] = timeit(lambda: ui.oa_notices_api(store, {"keyword": "通知"}), 50)
    out["notice_search_hits"] = ui.oa_notices_api(store, {"keyword": "通知"})["count"]
    out["notice_list_count"] = ui.oa_notices_api(store, {})["count"]
    return out


if args.cmd == "login":
    # 第 1 次含本进程内的惰性导入（Pillow、验证码模板等），之后为热态
    H.emit({"iterations": [do_login(args.route) for _ in range(max(1, args.repeat))]})
elif args.cmd == "sync":
    H.emit(do_sync())
elif args.cmd == "query":
    H.emit(do_query())
elif args.cmd == "e2e":
    lg = do_login(args.route)
    sy = do_sync()
    H.emit({"login": lg, "sync": sy, "blocked": H.BLOCKED})
elif args.cmd == "recalc":
    # 学业重算（v1 唯一的教务写操作）：bysc.do 提交 → byscjd.do 轮询 → 重新同步学业
    from jlu_toolkit import academic, ui
    store = ui.Store(ui.data_dir())
    job = academic.Recalculator(store, ui._client)
    s0 = snap()
    job.run(timeout=30, interval=0.2)
    H.emit({"job": job.status(), **delta(s0, snap())})
elif args.cmd == "probe":
    import urllib.request as ur
    H.emit({"cas": ur.urlopen("https://cas.jlu.edu.cn/tpass/login", timeout=5).status, "blocked": H.BLOCKED})
elif args.cmd == "ui":
    from jlu_toolkit import ui
    store = ui.Store(ui.data_dir())
    if args.demo:
        ui.seed_demo(store.root)
    handler = ui.make_handler(store)
    httpd = ui.ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    url = ui.launch_url(f"http://127.0.0.1:{httpd.server_address[1]}/", handler.auth_token)
    H.emit({"url": url, "pid": os.getpid(), "token": handler.auth_token, "root": str(store.root)})
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
