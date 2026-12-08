"""core-B57 / X2：直接运行保留的 v1 测试时，不得接触真实系统钥匙串。"""
import pytest

keyring = pytest.importorskip("keyring")


def test_default_backend_is_in_memory_during_tests():
    assert getattr(keyring.get_keyring(), "_superjlu_test_isolated", False), type(keyring.get_keyring())


def test_storage_key_lands_in_memory_backend(monkeypatch):
    monkeypatch.delenv("JLU_TOOLKIT_NO_KEYRING", raising=False)  # CI 默认关钥匙串；此处要验证开启时也只落到内存后端
    kr = keyring.get_keyring()
    assert getattr(kr, "_superjlu_test_isolated", False)  # 先确认隔离，再触发建钥，避免红灯时写进真实钥匙串
    from jlu_toolkit import secure_store
    assert secure_store._get_key(True)
    assert kr.items, "存储主密钥应写进测试内存后端"
