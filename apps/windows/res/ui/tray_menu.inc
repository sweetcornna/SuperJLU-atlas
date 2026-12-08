// Windows 托盘菜单占位视图，可由前端替换。
UINT Tray::menu() const {
    const auto now = shanghai_now();
    const auto today = now.substr(0, 10);
    const auto menu = CreatePopupMenu();
    AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, L"今日课程");
    bool listed = false;
    for (const auto& item : sessions_) {
        const auto course = item.GetObject();
        const auto start = std::wstring(course.GetNamedString(L"start"));
        if (!start.starts_with(today)) continue;
        const auto label = start.substr(11, 5) + L"  " + std::wstring(course.GetNamedString(L"title")) +
                           L"  " + std::wstring(course.GetNamedString(L"place"));
        AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, label.c_str());
        listed = true;
    }
    if (!listed) AppendMenuW(menu, MF_STRING | MF_GRAYED, 0, L"今天没有课");
    AppendMenuW(menu, MF_SEPARATOR, 0, nullptr);
    AppendMenuW(menu, MF_STRING, 1, L"打开课表");
    AppendMenuW(menu, MF_STRING, 2, L"同步");
    AppendMenuW(menu, MF_STRING, 3, L"退出");
    POINT position{};
    GetCursorPos(&position);
    SetForegroundWindow(window_);
    const auto chosen = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                                       position.x, position.y, 0, window_, nullptr);
    DestroyMenu(menu);
    PostMessageW(window_, WM_NULL, 0, 0);
    return chosen;
}
