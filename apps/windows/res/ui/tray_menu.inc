UINT Tray::menu() {
    const auto now = shanghai_now();
    const auto today = now.substr(0, 10);
    const auto dpi = GetDpiForWindow(window_);
    menu_font_ = CreateFontW(-MulDiv(labels::fontSize, dpi, 96), 0, 0, 0, labels::fontWeight,
                            FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS,
                            CLIP_DEFAULT_PRECIS, CLEARTYPE_QUALITY, DEFAULT_PITCH, L"Microsoft YaHei UI");
    const auto menu = CreatePopupMenu();
    std::deque<std::wstring> text;
    const auto row = [&](UINT id, std::wstring label, bool checked = false) {
        text.push_back(std::move(label));
        MENUITEMINFOW item{sizeof(item)};
        item.fMask = MIIM_FTYPE | MIIM_STATE | MIIM_ID | MIIM_DATA | MIIM_STRING;
        item.fType = MFT_OWNERDRAW;
        item.fState = id ? (checked ? MFS_CHECKED : MFS_ENABLED) : MFS_DISABLED;
        item.wID = id;
        item.dwItemData = reinterpret_cast<ULONG_PTR>(text.back().c_str());
        item.dwTypeData = text.back().data();
        InsertMenuItemW(menu, GetMenuItemCount(menu), TRUE, &item);
    };

    row(0, labels::today);
    bool listed = false;
    bool remaining = false;
    for (const auto& item : sessions_) {
        const auto course = item.GetObject();
        const auto start = std::wstring(course.GetNamedString(L"start"));
        if (!start.starts_with(today)) continue;
        const auto label = start.substr(11, 5) + L"  " + std::wstring(course.GetNamedString(L"title")) +
                           L"  " + std::wstring(course.GetNamedString(L"place"));
        row(0, label);
        listed = true;
        remaining |= std::wstring_view(course.GetNamedString(L"end")) > now;
    }
    if (has_snapshot_ && tray_needs_update(covered_through_, now, listed)) row(0, L"打开 SuperJLU 更新课表");
    else if (!listed) row(0, has_snapshot_ ? labels::noClassToday : labels::empty);
    else if (!remaining) row(0, labels::doneToday);
    row(1, L"打开课表");
    row(2, L"同步");
    row(tray_only_command, L"仅保留托盘");
    row(startup_command, packaged_ ? L"开机启动设置" : L"开机启动",
        !packaged_ && portable_startup_enabled(portable_startup_command()));
    row(3, L"退出");
    POINT position{};
    GetCursorPos(&position);
    SetForegroundWindow(window_);
    const auto chosen = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON,
                                       position.x, position.y, 0, window_, nullptr);
    DestroyMenu(menu);
    DeleteObject(menu_font_);
    menu_font_ = nullptr;
    PostMessageW(window_, WM_NULL, 0, 0);
    return chosen;
}

bool Tray::measure(MEASUREITEMSTRUCT& item) const {
    if (item.CtlType != ODT_MENU || !item.itemData) return false;
    const auto label = reinterpret_cast<const wchar_t*>(item.itemData);
    const auto dpi = GetDpiForWindow(window_);
    const auto dc = GetDC(window_);
    const auto old_font = SelectObject(dc, menu_font_);
    SIZE text{};
    GetTextExtentPoint32W(dc, label, static_cast<int>(wcslen(label)), &text);
    SelectObject(dc, old_font);
    ReleaseDC(window_, dc);
    item.itemWidth = std::min(text.cx, static_cast<LONG>(MulDiv(SJ_LAYOUT_SHEET_MAX, dpi, 96))) +
        MulDiv(3 * labels::paddingX, dpi, 96);
    item.itemHeight = MulDiv(labels::lineHeight + 2 * labels::paddingY, dpi, 96);
    return true;
}

bool Tray::draw(const DRAWITEMSTRUCT& item) const {
    if (item.CtlType != ODT_MENU || !item.itemData) return false;
    const bool dark = system_dark();
    const auto dc = item.hDC;
    const auto brush = static_cast<HBRUSH>(GetStockObject(DC_BRUSH));
    const auto dpi = GetDpiForWindow(window_);
    const auto padding = MulDiv(labels::paddingX, dpi, 96);
    const auto radius = MulDiv(labels::radius, dpi, 96);
    SetDCBrushColor(dc, SJ_COLORREF(dark ? SJ_DARK_SURFACE : SJ_LIGHT_SURFACE));
    FillRect(dc, &item.rcItem, brush);
    if (item.itemState & ODS_SELECTED) {
        SetDCBrushColor(dc, SJ_COLORREF(dark ? SJ_DARK_ACCENT_SOFT : SJ_LIGHT_ACCENT_SOFT));
        const auto old_brush = SelectObject(dc, brush);
        const auto old_pen = SelectObject(dc, GetStockObject(NULL_PEN));
        const auto& r = item.rcItem;
        RoundRect(dc, r.left + radius, r.top, r.right - radius, r.bottom, radius * 2, radius * 2);
        SelectObject(dc, old_pen);
        SelectObject(dc, old_brush);
    }
    const auto old_font = SelectObject(dc, menu_font_);
    SetBkMode(dc, TRANSPARENT);
    SetTextColor(dc, item.itemState & ODS_DISABLED ?
        SJ_COLORREF(dark ? SJ_DARK_INK2 : SJ_LIGHT_INK2) : SJ_COLORREF(dark ? SJ_DARK_INK : SJ_LIGHT_INK));
    auto rect = item.rcItem;
    rect.left += padding;
    if (item.itemState & ODS_CHECKED)
        DrawTextW(dc, L"✓", 1, &rect, DT_SINGLELINE | DT_VCENTER);
    rect.left += padding;
    rect.right -= padding;
    DrawTextW(dc, reinterpret_cast<const wchar_t*>(item.itemData), -1, &rect,
              DT_SINGLELINE | DT_VCENTER | DT_END_ELLIPSIS | DT_NOPREFIX);
    SelectObject(dc, old_font);
    return true;
}
