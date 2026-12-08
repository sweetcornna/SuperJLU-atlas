#include <windows.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <wincodec.h>
#include <winhttp.h>
#include <appmodel.h>
#include <winrt/Windows.Data.Xml.Dom.h>
#include <winrt/Windows.UI.Notifications.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <sj_theme.h>
#include "widget-strings.generated.h"

#include "desktop.h"

#include <algorithm>
#include <array>
#include <cwchar>
#include <deque>

namespace atlas {
namespace {
using winrt::Windows::Data::Xml::Dom::XmlDocument;
using namespace winrt::Windows::UI::Notifications;
constexpr auto startup_key = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr auto startup_value = L"SuperJLU Atlas";

bool portable_startup_enabled() {
    DWORD size = 0;
    return RegGetValueW(HKEY_CURRENT_USER, startup_key, startup_value, RRF_RT_REG_SZ,
                        nullptr, nullptr, &size) == ERROR_SUCCESS;
}

class Clipboard {
public:
    explicit Clipboard(HWND owner, bool allow_busy = false) : opened_(OpenClipboard(owner)) {
        if (!opened_ && !(allow_busy && GetLastError() == ERROR_ACCESS_DENIED))
            check_win(false, L"io", L"打开剪贴板失败");
    }
    ~Clipboard() { if (opened_) CloseClipboard(); }
    explicit operator bool() const { return opened_; }
    Clipboard(const Clipboard&) = delete;
private:
    bool opened_;
};

void clipboard_data(UINT format, const void* data, size_t size) {
    HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE, size);
    check_win(memory != nullptr, L"io", L"分配剪贴板内存失败");
    void* mapped = GlobalLock(memory);
    if (!mapped) {
        const auto error = GetLastError();
        GlobalFree(memory);
        SetLastError(error);
        check_win(false, L"io", L"锁定剪贴板内存失败");
    }
    memcpy(mapped, data, size);
    GlobalUnlock(memory);
    if (!SetClipboardData(format, memory)) {
        const auto error = GetLastError();
        GlobalFree(memory);
        SetLastError(error);
        check_win(false, L"io", L"写剪贴板失败");
    }
}

std::wstring dialog_path(IFileDialog* dialog) {
    winrt::com_ptr<IShellItem> item;
    winrt::check_hresult(dialog->GetResult(item.put()));
    PWSTR acquired = nullptr;
    winrt::check_hresult(item->GetDisplayName(SIGDN_FILESYSPATH, &acquired));
    const auto free = [](wchar_t* text) { CoTaskMemFree(text); };
    const std::unique_ptr<wchar_t, decltype(free)> path(acquired, free);
    return path.get();
}

bool show_dialog(IFileDialog* dialog, HWND owner, FILEOPENDIALOGOPTIONS options) {
    FILEOPENDIALOGOPTIONS current{};
    winrt::check_hresult(dialog->GetOptions(&current));
    winrt::check_hresult(dialog->SetOptions(current | options | FOS_FORCEFILESYSTEM | FOS_NOCHANGEDIR));
    const auto result = dialog->Show(owner);
    if (result == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return false;
    winrt::check_hresult(result);
    return true;
}

std::wstring file_pattern(std::wstring_view accept) {
    if (accept == L"*/*") return L"*.*";
    if (accept == L"image/*") return L"*.png;*.jpg;*.jpeg;*.bmp;*.gif;*.tif;*.tiff;*.webp";
    if (accept == L"text/*") return L"*.txt;*.csv;*.html;*.md;*.ics";
    if (accept == L"text/csv") return L"*.csv";
    if (accept == L"application/json") return L"*.json";
    if (accept == L"text/calendar") return L"*.ics";
    if (accept == L"application/vnd.ms-excel") return L"*.xls";
    if (accept == L"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return L"*.xlsx";
    if (!accept.starts_with(L'.')) {
        wchar_t value[128]{};
        DWORD size = sizeof(value);
        const auto key = L"MIME\\Database\\Content Type\\" + std::wstring(accept);
        if (RegGetValueW(HKEY_CLASSES_ROOT, key.c_str(), L"Extension", RRF_RT_REG_SZ,
                         nullptr, value, &size) == ERROR_SUCCESS)
            return std::wstring(L"*") + value;
        return {};
    }
    if (accept.size() <= 1 || accept.find_first_not_of(
        L".abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != accept.npos) return {};
    return L"*" + std::wstring(accept);
}

NOTIFYICONDATAW tray_data(HWND window) {
    NOTIFYICONDATAW data{};
    data.cbSize = sizeof(data);
    data.hWnd = window;
    data.uID = 1;
    return data;
}

template<size_t N>
void copy_label(wchar_t (&out)[N], std::wstring_view value) {
    auto count = std::min(value.size(), N - 1);
    if (count && IS_HIGH_SURROGATE(value[count - 1])) --count;
    std::copy_n(value.data(), count, out);
    out[count] = L'\0';
}
}  // namespace

bool packaged_app() {
    UINT32 length = 0;
    return GetCurrentPackageFullName(&length, nullptr) == ERROR_INSUFFICIENT_BUFFER;
}

bool system_dark() {
    DWORD light = 1;
    DWORD size = sizeof(light);
    RegGetValueW(HKEY_CURRENT_USER, L"Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize",
                 L"AppsUseLightTheme", RRF_RT_REG_DWORD, nullptr, &light, &size);
    return light == 0;
}

JsonObject app_info(bool headless, bool debug) {
    OSVERSIONINFOW version{sizeof(version)};
    const auto ntdll = GetModuleHandleW(L"ntdll.dll");
    using Version = LONG (WINAPI*)(OSVERSIONINFOW*);
    const auto get_version = reinterpret_cast<Version>(GetProcAddress(ntdll, "RtlGetVersion"));
    winrt::check_nt(get_version(&version));
    const auto os = std::to_wstring(version.dwMajorVersion) + L"." +
                    std::to_wstring(version.dwMinorVersion) + L"." + std::to_wstring(version.dwBuildNumber);
    wchar_t locale[LOCALE_NAME_MAX_LENGTH]{};
    GetUserDefaultLocaleName(locale, std::size(locale));
    BOOL animations = TRUE;
    SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &animations, 0);
    const auto capabilities = headless ? array({str(L"legacy-import"), str(L"store-cas")}) :
        array({str(L"tray"), str(L"widgets"), str(L"notifications"), str(L"schedule-notifications"),
               str(L"file-save"), str(L"file-pick"), str(L"legacy-import"), str(L"store-cas")});
    return object({{L"platform", str(headless ? L"headless" : L"windows")}, {L"osVersion", str(os)},
                   {L"appVersion", str(ATLAS_VERSION)}, {L"build", str(ATLAS_BUILD)},
                   {L"locale", str(locale)}, {L"colorScheme", str(system_dark() ? L"dark" : L"light")},
                   {L"reduceMotion", boolean(!animations)}, {L"debug", boolean(debug)},
                   {L"textScale", num(winrt::Windows::UI::ViewManagement::UISettings{}.TextScaleFactor())},
                   {L"capabilities", capabilities},
                   {L"safeArea", object({{L"top", num(0)}, {L"right", num(0)}, {L"bottom", num(0)}, {L"left", num(0)}})}});
}

void open_url(std::wstring_view input) {
    constexpr std::wstring_view control(L"\0\r\n\t", 4);
    require(input.find_first_of(control) == input.npos, L"denied", L"无效的外部链接");
    URL_COMPONENTSW url{};
    url.dwStructSize = sizeof(url);
    url.dwHostNameLength = url.dwUserNameLength = url.dwPasswordLength = DWORD(-1);
    const std::wstring text(input);
    require(WinHttpCrackUrl(text.c_str(), static_cast<DWORD>(text.size()), 0, &url) &&
            (url.nScheme == INTERNET_SCHEME_HTTP || url.nScheme == INTERNET_SCHEME_HTTPS) &&
            url.dwHostNameLength != 0 && url.dwUserNameLength == 0 && url.dwPasswordLength == 0,
            L"denied", L"仅支持打开 HTTP 和 HTTPS 链接");
    SHELLEXECUTEINFOW action{sizeof(action)};
    action.fMask = SEE_MASK_FLAG_NO_UI;
    action.lpVerb = L"open";
    action.lpFile = text.c_str();
    action.nShow = SW_SHOWNORMAL;
    check_win(ShellExecuteExW(&action), L"io", L"打开系统浏览器失败");
}

JsonObject decode_gray(std::wstring_view encoded, bool rgb_mask) {
    const auto bytes = unbase64(encoded);
    winrt::com_ptr<IStream> stream;
    stream.attach(SHCreateMemStream(bytes.data(), static_cast<UINT>(bytes.size())));
    require(static_cast<bool>(stream), L"io", L"无法创建图片流");
    winrt::com_ptr<IWICImagingFactory> factory;
    factory.capture(CoCreateInstance, CLSID_WICImagingFactory, nullptr, CLSCTX_INPROC_SERVER);
    winrt::com_ptr<IWICBitmapDecoder> decoder;
    winrt::check_hresult(factory->CreateDecoderFromStream(stream.get(), nullptr, WICDecodeMetadataCacheOnDemand, decoder.put()));
    GUID type{};
    winrt::check_hresult(decoder->GetContainerFormat(&type));
    require(type == GUID_ContainerFormatJpeg || type == GUID_ContainerFormatPng, L"unsupported", L"仅支持 JPEG 和 PNG");
    winrt::com_ptr<IWICBitmapFrameDecode> frame;
    winrt::check_hresult(decoder->GetFrame(0, frame.put()));
    winrt::com_ptr<IWICFormatConverter> converter;
    winrt::check_hresult(factory->CreateFormatConverter(converter.put()));
    winrt::check_hresult(converter->Initialize(frame.get(), rgb_mask ? GUID_WICPixelFormat32bppBGRA : GUID_WICPixelFormat8bppGray,
                         WICBitmapDitherTypeNone, nullptr, 0, WICBitmapPaletteTypeCustom));
    UINT width = 0, height = 0;
    winrt::check_hresult(converter->GetSize(&width, &height));
    const UINT channels = rgb_mask ? 4 : 1;
    const auto count = static_cast<uint64_t>(width) * height;
    require(count <= UINT_MAX / channels, L"io", L"灰度图超出 Windows 图片接口可处理的大小");
    Bytes pixels(static_cast<size_t>(count) * channels);
    winrt::check_hresult(converter->CopyPixels(nullptr, width * channels, static_cast<UINT>(pixels.size()), pixels.data()));
    if (rgb_mask) {
        for (size_t index = 0; index < count; ++index) {
            const auto* bgra = pixels.data() + index * 4;
            pixels[index] = bgra[0] < 50 && bgra[1] < 50 && bgra[2] < 50 ? 0 : 255;
        }
        pixels.resize(static_cast<size_t>(count));
    }
    return object({{L"width", num(width)}, {L"height", num(height)}, {L"pixels", str(base64(pixels))}});
}

IJsonValue save_file(HWND owner, const JsonObject& spec) {
    winrt::com_ptr<IFileSaveDialog> dialog;
    dialog.capture(CoCreateInstance, CLSID_FileSaveDialog, nullptr, CLSCTX_INPROC_SERVER);
    const auto name = spec.GetNamedString(L"name");
    const auto filename = fs::path(std::wstring_view(name)).filename();
    require(!filename.empty(), L"denied", L"无效的文件名");
    winrt::check_hresult(dialog->SetFileName(filename.c_str()));
    const auto ext = filename.extension().wstring();
    if (ext.size() > 1) winrt::check_hresult(dialog->SetDefaultExtension(ext.c_str() + 1));
    if (!show_dialog(dialog.get(), owner, FOS_OVERWRITEPROMPT | FOS_PATHMUSTEXIST)) return str(L"cancelled");
    atomic_write(fs::path(dialog_path(dialog.get())), unbase64(spec.GetNamedString(L"data")));
    return str(L"saved");
}

IJsonValue pick_file(HWND owner, const JsonObject& options) {
    const auto max = options.GetNamedNumber(L"maxBytes");
    require(max >= 0 && max <= 9007199254740991.0, L"denied", L"文件大小上限无效");
    winrt::com_ptr<IFileOpenDialog> dialog;
    dialog.capture(CoCreateInstance, CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER);
    std::wstring filter;
    const auto accepts = options.GetNamedArray(L"accept");
    for (const auto& item : accepts) {
        const auto pattern = file_pattern(item.GetString());
        if (pattern.empty()) continue;
        if (!filter.empty()) filter += L';';
        filter += pattern;
    }
    if (accepts.Size()) {
        require(!filter.empty(), L"unsupported", L"Windows 无法解析这些文件类型");
        const COMDLG_FILTERSPEC types[] = {{L"允许的文件", filter.c_str()}};
        winrt::check_hresult(dialog->SetFileTypes(1, types));
    }
    if (!show_dialog(dialog.get(), owner, FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST)) return nil();
    const fs::path path(dialog_path(dialog.get()));
    const auto data = read_file(path, static_cast<uint64_t>(max));
    require(data.has_value(), L"not_found", L"文件已移走");
    return object({{L"name", str(path.filename().wstring())}, {L"data", str(base64(*data))}});
}

std::wstring clipboard_read(HWND owner) {
    Clipboard access(owner);
    if (!IsClipboardFormatAvailable(CF_UNICODETEXT)) return {};
    const auto data = GetClipboardData(CF_UNICODETEXT);
    check_win(data != nullptr, L"io", L"读取剪贴板失败");
    auto* text = static_cast<const wchar_t*>(GlobalLock(data));
    check_win(text != nullptr, L"io", L"读取剪贴板文本失败");
    const auto units = GlobalSize(data) / sizeof(wchar_t);
    const std::wstring value(text, std::find(text, text + units, L'\0'));
    GlobalUnlock(data);
    return value;
}

DWORD clipboard_write(HWND owner, std::wstring_view text, bool sensitive) {
    {
        Clipboard access(owner);
        check_win(EmptyClipboard(), L"io", L"清空剪贴板失败");
        if (sensitive) {
            const DWORD off = 0;
            const DWORD on = 1;
            clipboard_data(RegisterClipboardFormatW(L"ExcludeClipboardContentFromMonitorProcessing"), &on, sizeof(on));
            clipboard_data(RegisterClipboardFormatW(L"CanIncludeInClipboardHistory"), &off, sizeof(off));
            clipboard_data(RegisterClipboardFormatW(L"CanUploadToCloudClipboard"), &off, sizeof(off));
        }
        const std::wstring value(text);
        clipboard_data(CF_UNICODETEXT, value.c_str(), (value.size() + 1) * sizeof(wchar_t));
    }
    return GetClipboardSequenceNumber();
}

bool clipboard_clear(HWND owner, std::optional<DWORD> unchanged) {
    const auto same_write = [&] {
        return GetClipboardOwner() == owner && GetClipboardSequenceNumber() == *unchanged;
    };
    if (unchanged && !same_write()) return true;
    Clipboard access(owner, unchanged.has_value());
    if (!access) return false;
    if (!unchanged || same_write())
        check_win(EmptyClipboard(), L"io", L"清空剪贴板失败");
    return true;
}

void set_badge(HWND owner, int count) {
    winrt::com_ptr<ITaskbarList3> taskbar;
    taskbar.capture(CoCreateInstance, CLSID_TaskbarList, nullptr, CLSCTX_INPROC_SERVER);
    winrt::check_hresult(taskbar->HrInit());
    if (count == 0) {
        winrt::check_hresult(taskbar->SetOverlayIcon(owner, nullptr, nullptr));
        return;
    }
    constexpr int size = 16;
    BITMAPINFO bitmap{};
    bitmap.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    bitmap.bmiHeader.biWidth = size;
    bitmap.bmiHeader.biHeight = -size;
    bitmap.bmiHeader.biPlanes = 1;
    bitmap.bmiHeader.biBitCount = 32;
    bitmap.bmiHeader.biCompression = BI_RGB;
    DWORD* pixels = nullptr;
    const HDC dc = CreateCompatibleDC(nullptr);
    const HBITMAP color = CreateDIBSection(dc, &bitmap, DIB_RGB_COLORS, reinterpret_cast<void**>(&pixels), nullptr, 0);
    const auto original = SelectObject(dc, color);
    const auto label = count > 99 ? std::wstring(L"99+") : std::to_wstring(count);
    const auto brush = CreateSolidBrush(RGB(154, 68, 48));
    RECT bounds{0, 0, size, size};
    FillRect(dc, &bounds, brush);
    DeleteObject(brush);
    const HFONT font = CreateFontW(-9, 0, 0, 0, FW_BOLD, FALSE, FALSE, FALSE,
                                   DEFAULT_CHARSET, 0, 0, NONANTIALIASED_QUALITY, 0, L"Segoe UI");
    const auto old_font = SelectObject(dc, font);
    SetTextColor(dc, RGB(255, 255, 255));
    SetBkMode(dc, TRANSPARENT);
    DrawTextW(dc, label.c_str(), -1, &bounds, DT_CENTER | DT_VCENTER | DT_SINGLELINE);
    GdiFlush();
    for (int i = 0; i < size * size; ++i) pixels[i] |= 0xff000000;
    const std::array<BYTE, 32> mask_bits{};
    const auto mask = CreateBitmap(size, size, 1, 1, mask_bits.data());
    ICONINFO ii{TRUE, 0, 0, mask, color};
    const auto icon = CreateIconIndirect(&ii);
    SelectObject(dc, old_font);
    SelectObject(dc, original);
    DeleteObject(font);
    DeleteObject(mask);
    DeleteObject(color);
    DeleteDC(dc);
    const auto result = taskbar->SetOverlayIcon(owner, icon, label.c_str());
    DestroyIcon(icon);
    winrt::check_hresult(result);
}

Tray::Tray(HWND window, bool packaged) : window_(window), packaged_(packaged) {}

Tray::~Tray() {
    auto data = tray_data(window_);
    if (added_) Shell_NotifyIconW(NIM_DELETE, &data);
}

void Tray::add() {
    balloon_.closed();
    auto data = tray_data(window_);
    data.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP;
    data.uCallbackMessage = tray_message;
    data.hIcon = LoadIconW(GetModuleHandleW(nullptr), MAKEINTRESOURCEW(1));
    copy_label(data.szTip, L"SuperJLU Atlas");
    added_ = Shell_NotifyIconW(NIM_ADD, &data);
    if (added_) {
        data.uVersion = NOTIFYICON_VERSION_4;
        Shell_NotifyIconW(NIM_SETVERSION, &data);
    }
}

void Tray::validate_snapshot(const JsonObject& snapshot) {
    require(snapshot.GetNamedNumber(L"v", 0) == 2 &&
            snapshot.GetNamedString(L"timezone", L"") == L"Asia/Shanghai",
            L"unsupported", L"托盘不支持该版本的课表快照");
    const auto sessions = snapshot.GetNamedArray(L"sessions");
    for (const auto& item : sessions) {
        const auto course = item.GetObject();
        const auto start = course.GetNamedString(L"start");
        const auto end = course.GetNamedString(L"end");
        require(start.size() >= 16 && end.size() >= 16, L"denied", L"课表时间无效");
        course.GetNamedString(L"title");
        course.GetNamedString(L"place");
    }
}

void Tray::publish(const JsonObject& snapshot) {
    validate_snapshot(snapshot);
    const auto through = snapshot.GetNamedValue(L"coveredThrough", nil());
    covered_through_ = through.ValueType() == JsonValueType::Null ? L"" : std::wstring(through.GetString());
    sessions_ = snapshot.GetNamedArray(L"sessions");
    has_snapshot_ = true;
    refresh();
}

void Tray::clear_snapshot() {
    has_snapshot_ = false;
    covered_through_.clear();
    sessions_.Clear();
    refresh();
}

void Tray::reset() {
    balloons_.clear();
    if (balloon_.busy()) {
        auto data = tray_data(window_);
        data.uFlags = NIF_INFO;
        Shell_NotifyIconW(NIM_MODIFY, &data);
        balloon_.closed();
    }
    clear_snapshot();
}

void Tray::tip(std::wstring_view text) const {
    auto data = tray_data(window_);
    data.uFlags = NIF_TIP | NIF_SHOWTIP;
    copy_label(data.szTip, text);
    Shell_NotifyIconW(NIM_MODIFY, &data);
}

void Tray::refresh() {
    if (!added_) return;
    const auto now = shanghai_now();
    const bool needs_update = has_snapshot_ && tray_coverage_expired(covered_through_, now);
    constexpr std::wstring_view update = L"打开 SuperJLU 更新课表";
    for (const auto& item : sessions_) {
        const auto course = item.GetObject();
        const auto start = std::wstring(course.GetNamedString(L"start"));
        const auto end = std::wstring(course.GetNamedString(L"end"));
        if (end.substr(0, 19) <= now) continue;
        const auto label = start.substr(0, 19) <= now ? labels::now : labels::next;
        const auto lesson = std::wstring(label) + L" " + start.substr(11, 5) + L" " +
                            std::wstring(course.GetNamedString(L"title"));
        tip(needs_update ? std::wstring(update) + L"\n" + lesson : lesson);
        return;
    }
    tip(needs_update ? update : has_snapshot_ ? labels::noClassToday : labels::empty);
}

bool Tray::notification_allowed() const {
    return packaged_ ? ToastNotificationManager::CreateToastNotifier().Setting() == NotificationSetting::Enabled
                     : added_;
}

void Tray::show(const JsonObject& item, const RememberToast& remember) {
    require(notification_allowed(), L"io", L"Windows 通知暂不可用");
    item.GetNamedString(L"title");
    item.GetNamedString(L"body");
    if (!packaged_ && balloon_.busy()) {
        balloons_.push_back(item);
        return;
    }
    require(try_show(item, remember), L"io", L"显示 Windows 通知失败");
}

bool Tray::try_show(const JsonObject& item, const RememberToast& remember) {
    const auto expiry = notification_expiry(item);
    if (expiry && utc_now() >= *expiry) return true;
    if (!notification_allowed()) return false;
    const auto link = item.GetNamedString(L"deepLink", L"");
    if (packaged_) {
        XmlDocument xml;
        xml.LoadXml(L"<toast><visual><binding template=\"ToastGeneric\"><text/><text/></binding></visual></toast>");
        const auto root = xml.DocumentElement();
        root.SetAttribute(L"activationType", L"protocol");
        root.SetAttribute(L"launch", std::wstring_view(link).starts_with(L"superjlu://") ?
            link : winrt::hstring(L"superjlu://tab/schedule"));
        const auto texts = root.GetElementsByTagName(L"text");
        texts.Item(0).InnerText(item.GetNamedString(L"title"));
        texts.Item(1).InnerText(item.GetNamedString(L"body"));
        GUID guid{};
        winrt::check_hresult(CoCreateGuid(&guid));
        wchar_t tag[40]{};
        StringFromGUID2(guid, tag, static_cast<int>(std::size(tag)));
        remember(tag);
        const auto notifier = ToastNotificationManager::CreateToastNotifier();
        const auto due = item.HasKey(L"at") ? notification_time(item.GetNamedString(L"at")) : 0;
        if (due > utc_now()) {
            const auto toast = make_scheduled_toast(xml, due, expiry);
            toast.Tag(tag);
            notifier.AddToSchedule(toast);
        } else {
            ToastNotification toast(xml);
            toast.Tag(tag);
            if (expiry) toast.ExpirationTime(toast_time(*expiry));
            notifier.Show(toast);
        }
        return true;
    }
    if (balloon_.busy()) return false;
    auto data = tray_data(window_);
    data.uFlags = NIF_INFO;
    data.dwInfoFlags = NIIF_INFO;
    copy_label(data.szInfoTitle, item.GetNamedString(L"title"));
    copy_label(data.szInfo, item.GetNamedString(L"body"));
    if (!Shell_NotifyIconW(NIM_MODIFY, &data)) return false;
    balloon_.submitted(std::wstring_view(link).starts_with(L"superjlu://") ? std::wstring(link) : L"");
    return true;
}

void Tray::advance_balloons() {
    if (!balloons_.empty() && try_show(balloons_.front(), {})) balloons_.pop_front();
}

std::wstring Tray::balloon_event(UINT message) {
    if (message == NIN_BALLOONSHOW) balloon_.shown();
    if (message == NIN_BALLOONUSERCLICK) return balloon_.clicked();
    if (message == NIN_BALLOONHIDE || message == NIN_BALLOONTIMEOUT) balloon_.closed();
    return {};
}

void Tray::revoke_toast(std::wstring_view tag) {
    const auto notifier = ToastNotificationManager::CreateToastNotifier();
    for (const auto& pending : notifier.GetScheduledToastNotifications()) {
        if (std::wstring_view(pending.Tag()) == tag) notifier.RemoveFromSchedule(pending);
    }
    ToastNotificationManager::History().Remove(winrt::hstring(tag));
}

void Tray::toggle_startup() {
    if (packaged_) {
        ShellExecuteW(window_, L"open", L"ms-settings:startupapps", nullptr, nullptr, SW_SHOWNORMAL);
        return;
    }
    HKEY key{};
    const auto status = RegOpenKeyExW(HKEY_CURRENT_USER, startup_key, 0, KEY_SET_VALUE, &key);
    winrt::check_hresult(HRESULT_FROM_WIN32(status));
    const std::unique_ptr<std::remove_pointer_t<HKEY>, decltype(&RegCloseKey)> close(key, RegCloseKey);
    if (portable_startup_enabled()) {
        winrt::check_hresult(HRESULT_FROM_WIN32(RegDeleteValueW(key, startup_value)));
        return;
    }
    std::wstring executable(32768, L'\0');
    const auto length = GetModuleFileNameW(nullptr, executable.data(), static_cast<DWORD>(executable.size()));
    check_win(length > 0 && length < executable.size(), L"io", L"读取程序路径失败");
    executable.resize(length);
    const auto command = L"\"" + executable + L"\" --tray";
    winrt::check_hresult(HRESULT_FROM_WIN32(RegSetValueExW(key, startup_value, 0, REG_SZ,
        reinterpret_cast<const BYTE*>(command.c_str()), static_cast<DWORD>((command.size() + 1) * sizeof(wchar_t)))));
}

#include "../res/ui/tray_menu.inc"

}  // namespace atlas
