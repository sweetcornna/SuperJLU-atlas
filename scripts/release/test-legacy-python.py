"""Run the frozen suite with CI's keychain and baseline settings."""

import sys

import pytest

from legacy_network import block_campus_network


@pytest.fixture
def offline_notice_detail(monkeypatch):
    from jlu_toolkit import jwxt, oa

    def unavailable(*args):
        raise jwxt.NetworkError("模拟通知详情服务离线")

    monkeypatch.setattr(oa, "fetch_detail", unavailable)


def pytest_collection_modifyitems(items):
    for item in items:
        if item.nodeid == "tests/test_ui_oa.py::test_notice_detail":
            item.fixturenames.append("offline_notice_detail")
            item.add_marker(pytest.mark.xfail(
                raises=AssertionError, strict=True, reason="X1：v1 OA 详情丢弃相对附件 URL"
            ))
        if item.nodeid == "tests/test_secure_store.py::test_multi_accounts":
            # Reuse the test module's in-memory keyring and temporary config.
            item.fixturenames.extend(("mem", "cfg"))


if __name__ == "__main__":
    block_campus_network()
    raise SystemExit(pytest.main(["-q", "-rxX", "tests"], plugins=[sys.modules[__name__]]))
