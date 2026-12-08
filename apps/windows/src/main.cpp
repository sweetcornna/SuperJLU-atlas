#include "assets.h"
#include "desktop.h"
#include "http.h"
#include "storage.h"

#include <appmodel.h>
#include <dwmapi.h>
#include <WebView2EnvironmentOptions.h>

#include <shlwapi.h>
#include <shellapi.h>
#include <sj_theme.h>
#include <winrt/Windows.Networking.Connectivity.h>
#include <winrt/Windows.ApplicationModel.h>
#include <winrt/Windows.ApplicationModel.Activation.h>
#include <winrt/Windows.UI.ViewManagement.h>
#include <wrl.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <deque>
#include <functional>
#include <mutex>
#include <system_error>

namespace atlas {
namespace {
using Microsoft::WRL::Callback;
using winrt::Windows::Networking::Connectivity::NetworkInformation;
using winrt::Windows::Networking::Connectivity::NetworkConnectivityLevel;
using winrt::Windows::Networking::Connectivity::NetworkStatusChangedEventHandler;
constexpr wchar_t class_name[] = L"SuperJLU.Atlas.Window";
constexpr wchar_t test_class[] = L"SuperJLU.Atlas.TestWindow";
constexpr UINT wake_requests = WM_APP + 2;
constexpr UINT wake_worker = WM_APP + 3;
constexpr UINT activate_window = WM_APP + 4;
constexpr UINT network_changed = WM_APP + 5;
constexpr UINT fatal_window = WM_APP + 6;
constexpr UINT open_external = WM_APP + 7;
constexpr UINT text_scale_changed = WM_APP + 8;
constexpr ULONG_PTR app_link = 0x534a4c55;
constexpr COLORREF light_background = SJ_COLORREF(SJ_LIGHT_BG);
constexpr COLORREF dark_background = SJ_COLORREF(SJ_DARK_BG);
constexpr auto millis100ns = 10'000ULL;
constexpr auto day_ticks = 24 * 60 * 60 * 1000 * millis100ns;
// Windows only accepts planned toasts whose delivery time is still in the future.
constexpr auto toast_schedule_lead = 1000 * millis100ns;
constexpr UINT tray_tick_ms = 15000;
constexpr bool debug_build = ATLAS_DEBUG_BRIDGE != 0;

std::wstring windows_error(const HostError& error) {
    return std::wstring(error.code) + L": " + error.message;
}

std::wstring user_object_name(HANDLE object) {
    DWORD size = 0;
    GetUserObjectInformationW(object, UOI_NAME, nullptr, 0, &size);
    std::wstring name(size / sizeof(wchar_t), L'\0');
    check_win(GetUserObjectInformationW(object, UOI_NAME, name.data(), size, &size),
              L"io", L"读取 Windows 桌面名称失败");
    name.pop_back();
    return name;
}

std::wstring package_family() {
    std::array<wchar_t, PACKAGE_FAMILY_NAME_MAX_LENGTH + 1> family{};
    auto size = static_cast<UINT32>(family.size());
    const auto result = GetCurrentPackageFamilyName(&size, family.data());
    if (result == APPMODEL_ERROR_NO_PACKAGE) return {};
    if (result != ERROR_SUCCESS) fail(L"io", L"读取 MSIX 包标识失败 (" + std::to_wstring(result) + L")");
    return family.data();
}

JsonObject reply(const IJsonValue& id, const std::function<IJsonValue()>& run) {
    const auto error = [&](const wchar_t* code, std::wstring_view message) {
        return object({{L"id", id}, {L"ok", boolean(false)},
                       {L"error", object({{L"code", str(code)}, {L"message", str(message)}})}});
    };
    try {
        return object({{L"id", id}, {L"ok", boolean(true)}, {L"result", run()}});
    } catch (const HostError& problem) {
        return error(problem.code, problem.message);
    } catch (const fs::filesystem_error&) {
        return error(L"io", L"文件操作失败");
    } catch (const winrt::hresult_error& problem) {
        return error(problem.code() == E_INVALIDARG || problem.code() == E_BOUNDS ? L"denied" : L"io",
                     problem.message());
    } catch (const std::exception&) {
        return error(L"internal", L"Windows 宿主操作失败");
    }
}

class Console {
public:
    Console() {
        if (!valid(GetStdHandle(STD_INPUT_HANDLE)) || !valid(GetStdHandle(STD_OUTPUT_HANDLE)) ||
            !valid(GetStdHandle(STD_ERROR_HANDLE))) {
            const std::array existing{GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE),
                                      GetStdHandle(STD_ERROR_HANDLE)};
            AttachConsole(ATTACH_PARENT_PROCESS);
            if (valid(existing[0])) SetStdHandle(STD_INPUT_HANDLE, existing[0]);
            if (valid(existing[1])) SetStdHandle(STD_OUTPUT_HANDLE, existing[1]);
            if (valid(existing[2])) SetStdHandle(STD_ERROR_HANDLE, existing[2]);
        }
    }

    static void write(DWORD stream, std::wstring_view value) {
        const auto handle = GetStdHandle(stream);
        if (!valid(handle)) return;
        DWORD mode = 0;
        if (GetConsoleMode(handle, &mode)) {
            DWORD written = 0;
            check_win(WriteConsoleW(handle, value.data(), static_cast<DWORD>(value.size()), &written, nullptr),
                      L"io", L"写控制台失败");
            return;
        }
        const auto utf = winrt::to_string(value);
        write_all(handle, {reinterpret_cast<const BYTE*>(utf.data()), utf.size()});
    }

    IJsonValue read(bool secret) {
        const auto handle = GetStdHandle(STD_INPUT_HANDLE);
        if (!valid(handle)) return nil();
        DWORD mode = 0;
        if (GetConsoleMode(handle, &mode)) return read_console(handle, mode, secret);

        for (;;) {
            const auto newline = pending_.find('\n');
            if (newline != pending_.npos || eof_) {
                if (eof_ && pending_.empty()) return nil();
                auto line = pending_.substr(0, newline);
                pending_.erase(0, newline == pending_.npos ? pending_.size() : newline + 1);
                if (!line.empty() && line.back() == '\r') line.pop_back();
                return str(winrt::to_hstring(line));
            }
            char block[4096]{};
            DWORD size = 0;
            if (!ReadFile(handle, block, sizeof(block), &size, nullptr)) {
                const auto error = GetLastError();
                check_win(error == ERROR_BROKEN_PIPE || error == ERROR_HANDLE_EOF, L"io", L"读取标准输入失败");
            }
            eof_ = size == 0;
            pending_.append(block, size);
        }
    }

private:
    static bool valid(HANDLE handle) { return handle && handle != INVALID_HANDLE_VALUE; }

    static IJsonValue read_console(HANDLE input, DWORD mode, bool secret) {
        if (secret) check_win(SetConsoleMode(input, mode & ~ENABLE_ECHO_INPUT), L"io", L"关闭终端回显失败");
        const auto restore = [mode, secret](void* handle) {
            if (secret) SetConsoleMode(handle, mode);
        };
        const std::unique_ptr<void, decltype(restore)> guard(input, restore);
        std::wstring line;
        for (;;) {
            wchar_t chunk[512]{};
            DWORD size = 0;
            check_win(ReadConsoleW(input, chunk, std::size(chunk), &size, nullptr), L"io", L"读取控制台失败");
            if (!size) break;
            line.append(chunk, size);
            if (line.ends_with(L'\n')) break;
        }
        if (secret) write(STD_ERROR_HANDLE, L"\r\n");
        if (line.empty() || line.starts_with(wchar_t(26))) return nil();
        if (line.ends_with(L'\n')) line.pop_back();
        if (line.ends_with(L'\r')) line.pop_back();
        return str(line);
    }

    std::string pending_;
    bool eof_ = false;
};

struct WorkerReplies {
    std::mutex lock;
    HWND window = nullptr;
    std::deque<std::wstring> finished;

    void send(std::wstring json) {
        const std::scoped_lock guard(lock);
        if (!window) return;
        finished.push_back(std::move(json));
        PostMessageW(window, wake_worker, 0, 0);
    }

    std::deque<std::wstring> take() {
        const std::scoped_lock guard(lock);
        return std::exchange(finished, {});
    }
};

struct Work {
    std::shared_ptr<WorkerReplies> replies;
    std::wstring id;
    std::function<IJsonValue()> run;

    static void CALLBACK invoke(PTP_CALLBACK_INSTANCE, void* data) {
        const std::unique_ptr<Work> task(static_cast<Work*>(data));
        winrt::init_apartment();
        {
            const auto id = JsonValue::Parse(task->id);
            task->replies->send(std::wstring(reply(id, task->run).Stringify()));
        }
        winrt::uninit_apartment();
    }
};

struct Options {
    bool headless = false;
    fs::path test_dir;
    std::optional<uint16_t> simulator_port;
    bool test_page = false;
    bool simulator_test = false;
    bool start_in_tray = false;
    bool local_cli = false;
    std::wstring local_test;
    JsonArray argv;
    std::wstring link;

    bool mcp() const { return headless && argv.Size() && argv.GetStringAt(0) == L"mcp"; }
};

COLORREF parse_color(std::wstring_view text) {
    require((text.size() == 4 || text.size() == 7) && text.front() == L'#',
            L"denied", L"背景颜色须为 #RGB 或 #RRGGBB");
    const auto hex = [](wchar_t c) -> unsigned {
        if (c >= L'0' && c <= L'9') return c - L'0';
        if (c >= L'a' && c <= L'f') return c - L'a' + 10;
        if (c >= L'A' && c <= L'F') return c - L'A' + 10;
        fail(L"denied", L"无效的背景颜色");
    };
    if (text.size() == 4) return RGB(hex(text[1]) * 17, hex(text[2]) * 17, hex(text[3]) * 17);
    return RGB(hex(text[1]) * 16 + hex(text[2]), hex(text[3]) * 16 + hex(text[4]),
               hex(text[5]) * 16 + hex(text[6]));
}

COREWEBVIEW2_COLOR browser_color(COLORREF color) {
    return {255, GetRValue(color), GetGValue(color), GetBValue(color)};
}

std::wstring resource_source(ICoreWebView2WebMessageReceivedEventArgs* args) {
    LPWSTR raw = nullptr;
    winrt::check_hresult(args->get_Source(&raw));
    const auto free = [](wchar_t* text) { CoTaskMemFree(text); };
    const std::unique_ptr<wchar_t, decltype(free)> text(raw, free);
    return text.get();
}

JsonObject csv_environment() {
    JsonObject result;
    for (const auto name : {L"JLU_SCHEDULE_CSV", L"JLU_GRADES_CSV", L"JLU_EXAMS_CSV"}) {
        const auto value = get_env(name);
        if (!value.empty()) result.Insert(name, str(value));
    }
    return result;
}

class App {
public:
    explicit App(Options options)
        : options_(std::move(options)), root_(options_.test_dir.empty() ? local_data() : options_.test_dir),
          storage_(root_, options_.test_dir.empty() || options_.local_cli || !options_.local_test.empty() ?
              legacy_root() : root_ / L"legacy",
              options_.test_dir.empty() ? std::wstring(app_service) : root_.filename().wstring(),
              options_.test_dir.empty() ? std::wstring(legacy_service) : root_.filename().wstring() + L".Legacy",
              options_.mcp()),
          reminders_(storage_), tray_only_(options_.start_in_tray),
          system_dark_(system_dark()), background_(system_dark_ ? dark_background : light_background),
          link_(options_.link), worker_replies_(std::make_shared<WorkerReplies>()) {
        FILETIME start{}, exit{}, kernel{}, user{};
        check_win(GetProcessTimes(GetCurrentProcess(), &start, &exit, &kernel, &user),
                  L"io", L"获取进程启动时间失败");
        started_ = (uint64_t(start.dwHighDateTime) << 32) | start.dwLowDateTime;
        if (options_.headless) console_ = std::make_shared<Console>();
    }

    ~App() {
        text_scale_subscription_.revoke();
        if (network_token_.value) NetworkInformation::NetworkStatusChanged(network_token_);
        close_webview();
        std::scoped_lock guard(worker_replies_->lock);
        worker_replies_->window = nullptr;
    }

    int run(HINSTANCE instance) {
        const auto name = options_.test_dir.empty() ? class_name : test_class;
        if (!options_.headless && !claim_window(name)) return 0;
        if (!options_.mcp()) {
            recover_storage();
            store_changes_.emplace(root_);
            if (!storage_error_) {
                const auto reset = storage_.reset_state();
                generation_ = reset.generation;
                storage_complete_ = reset.complete;
            }
            reminders_.reset(generation_);
        }
        emit_link();
        WNDCLASSEXW wc{sizeof(wc)};
        wc.lpfnWndProc = window_proc;
        wc.hInstance = instance;
        wc.hCursor = LoadCursorW(nullptr, IDC_ARROW);
        wc.hIcon = LoadIconW(instance, MAKEINTRESOURCEW(1));
        wc.lpszClassName = name;
        check_win(RegisterClassExW(&wc) != 0, L"io", L"注册应用窗口失败");
        HWND parent = options_.headless ? HWND_MESSAGE : nullptr;
        const DWORD style = options_.headless ? 0 : WS_OVERLAPPEDWINDOW;
        const auto dpi = GetDpiForSystem();
        RECT bounds{0, 0, MulDiv(1000, dpi, 96), MulDiv(700, dpi, 96)};
        AdjustWindowRectExForDpi(&bounds, style, FALSE, 0, dpi);
        if (!options_.start_in_tray) start_webview();
        const auto created = CreateWindowExW(0, name, L"SuperJLU Atlas", style, CW_USEDEFAULT, CW_USEDEFAULT,
            bounds.right - bounds.left, bounds.bottom - bounds.top, parent, nullptr, instance, this);
        check_win(created != nullptr, L"io", L"创建应用窗口失败");
        worker_replies_->window = window_;
        window_ready_ = true;
        if (environment_) create_controller();
        if (startup_failed_) PostMessageW(window_, fatal_window, 0, 0);

        if (!options_.headless) {
            taskbar_created_ = RegisterWindowMessageW(L"TaskbarCreated");
            taskbar_button_created_ = RegisterWindowMessageW(L"TaskbarButtonCreated");
            WNDCLASSW mask_class{};
            mask_class.lpfnWndProc = mask_proc;
            mask_class.hInstance = instance;
            mask_class.lpszClassName = L"SuperJLU.Atlas.StartupMask";
            check_win(RegisterClassW(&mask_class), L"io", L"注册启动遮罩失败");
            mask_ = CreateWindowExW(0, mask_class.lpszClassName, nullptr, WS_CHILD, 0, 0, 0, 0,
                                    window_, nullptr, instance, this);
            check_win(mask_ != nullptr, L"io", L"创建启动遮罩失败");
            SetEvent(window_created_.get());
            apply_color(system_dark_, background_);
            if (!options_.start_in_tray) ShowWindow(window_, SW_SHOWNORMAL);
        }
        if (!options_.headless) {
            tray_ = std::make_unique<Tray>(window_, packaged_app());
            tray_->add();
            reconcile_tray();
            retract_toasts();
            if constexpr (debug_build) {
                if (options_.local_test == L"tray-measure") tray_refresh_due_ = utc_now();
            }
            arm_tray_refresh();
            quarantine_prune_due_ = utc_now() + day_ticks;
            SetTimer(window_, tray_timer, tray_tick_ms, nullptr);
            network_token_ = NetworkInformation::NetworkStatusChanged(
                NetworkStatusChangedEventHandler([target = window_](const auto&) {
                    PostMessageW(target, network_changed, 0, 0);
                }));
            text_scale_subscription_ = ui_settings_.TextScaleFactorChanged(winrt::auto_revoke,
                [target = window_](const auto&, const auto&) { PostMessageW(target, text_scale_changed, 0, 0); });
        }

        const DWORD handles = store_changes_ ? 1 : 0;
        const HANDLE changes = store_changes_ ? store_changes_->event() : nullptr;
        ULONGLONG rescan_at = 0;
        for (;;) {
            const auto now = GetTickCount64();
            if (store_changes_ && store_changes_->pending()) {
                if (!rescan_at) rescan_at = now + 250;
            } else rescan_at = 0;
            const DWORD timeout = !rescan_at ? INFINITE :
                rescan_at > now ? static_cast<DWORD>(rescan_at - now) : 0;
            const auto result = MsgWaitForMultipleObjectsEx(handles, handles ? &changes : nullptr,
                timeout, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
            const auto notified = handles && result == WAIT_OBJECT_0;
            if (notified || (rescan_at && GetTickCount64() >= rescan_at)) {
                rescan_at = 0;
                try {
                    emit_store_changes(notified);
                } catch (const HostError& error) {
                    OutputDebugStringW(windows_error(error).c_str());
                } catch (const winrt::hresult_error& error) {
                    OutputDebugStringW(error.message().c_str());
                } catch (const std::exception& error) {
                    OutputDebugStringA(error.what());
                }
            }
            if (!notified && result != WAIT_TIMEOUT) {
                check_win(result == WAIT_OBJECT_0 + handles, L"io", L"Windows 消息循环失败");
                MSG message{};
                while (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
                    if (message.message == WM_QUIT) return static_cast<int>(message.wParam);
                    TranslateMessage(&message);
                    DispatchMessageW(&message);
                }
            }
        }
    }

private:
    void recover_storage() {
        try {
            storage_.recover(options_.test_dir.empty() ? package_family() : std::wstring{});
            storage_error_.reset();
        } catch (const HostError& error) {
            if (options_.headless || std::wstring_view(error.code) != L"crypto") throw;
            storage_error_ = error;
        }
    }

    bool claim_window(const std::wstring& name) {
        const auto id = L"Local\\" + name;
        window_created_.attach(CreateEventW(nullptr, TRUE, FALSE, (id + L".Created").c_str()));
        instance_.attach(CreateMutexW(nullptr, FALSE, (id + L".Instance").c_str()));
        check_win(static_cast<bool>(window_created_) && static_cast<bool>(instance_), L"io", L"建立单实例失败");
        const HANDLE handles[] = {instance_.get(), window_created_.get()};
        for (;;) {
            const auto result = WaitForMultipleObjects(std::size(handles), handles, FALSE, INFINITE);
            if (result == WAIT_OBJECT_0 || result == WAIT_ABANDONED_0) break;
            check_win(result == WAIT_OBJECT_0 + 1, L"io", L"等待应用实例失败");
            if (options_.start_in_tray) return false;
            if (const auto other = FindWindowW(name.c_str(), nullptr)) {
                DWORD pid = 0;
                GetWindowThreadProcessId(other, &pid);
                AllowSetForegroundWindow(pid);
                if (link_.empty()) {
                    if (PostMessageW(other, activate_window, 0, 0)) return false;
                } else {
                    const COPYDATASTRUCT payload{app_link, static_cast<DWORD>((link_.size() + 1) * sizeof(wchar_t)),
                                                 link_.data()};
                    DWORD_PTR accepted = 0;
                    if (SendMessageTimeoutW(other, WM_COPYDATA, 0, reinterpret_cast<LPARAM>(&payload),
                            SMTO_ABORTIFHUNG | SMTO_ERRORONEXIT, 1000, &accepted) && accepted) {
                        PostMessageW(other, activate_window, 0, 0);
                        return false;
                    }
                }
            }
            // The previous owner's manual-reset event can still be signaled.
            // Pause before polling it again, while still allowing immediate takeover.
            const auto takeover = WaitForSingleObject(instance_.get(), 25);
            if (takeover == WAIT_OBJECT_0 || takeover == WAIT_ABANDONED) break;
            check_win(takeover == WAIT_TIMEOUT, L"io", L"接管应用实例失败");
        }
        ResetEvent(window_created_.get());
        return true;
    }

    void start_webview() {
        webview_stage_ = L"Environment";
        webview_starting_ = true;
        webview_started_ = utc_now();
        auto profile = root_ / L"webview2";
        if (options_.headless) {
            DWORD session = 0;
            check_win(ProcessIdToSessionId(GetCurrentProcessId(), &session), L"io", L"读取 Windows 会话失败");
            profile = headless_profile(local_data().parent_path(), session,
                user_object_name(GetProcessWindowStation()), user_object_name(GetThreadDesktop(GetCurrentThreadId())));
        }
        view_generation_ = generation_;
        const auto callback = Callback<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
            [this](HRESULT status, ICoreWebView2Environment* environment) {
                if (FAILED(status) || !environment) {
                    startup_error(status);
                    return S_OK;
                }
                environment_.copy_from(environment);
                environment_ready_ = utc_now();
                if (window_ready_) create_controller();
                return S_OK;
            });
        const auto options = Microsoft::WRL::Make<CoreWebView2EnvironmentOptions>();
        options->put_AreBrowserExtensionsEnabled(FALSE);
        const auto status = CreateCoreWebView2EnvironmentWithOptions(nullptr, profile.c_str(), options.Get(), callback.Get());
        if (FAILED(status)) startup_error(status);
    }

    void create_controller() {
        const auto callback = Callback<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
            [this](HRESULT result, ICoreWebView2Controller* controller) {
                if (FAILED(result) || !controller) {
                    startup_error(result);
                    return S_OK;
                }
                try {
                    webview_starting_ = false;
                    install(controller);
                } catch (const winrt::hresult_error& error) {
                    startup_error(error.code());
                } catch (...) {
                    startup_error(E_FAIL);
                }
                return S_OK;
            });
        webview_stage_ = L"Controller";
        const auto parent = options_.headless ? HWND_MESSAGE : window_;
        const auto result = environment_->CreateCoreWebView2Controller(parent, callback.Get());
        if (FAILED(result)) startup_error(result);
    }

    void install(ICoreWebView2Controller* controller) {
        webview_stage_ = L"CoreWebView2";
        controller_.copy_from(controller);
        controller_ready_ = utc_now();
        winrt::check_hresult(controller->get_CoreWebView2(web_.put()));
        controller2_ = controller_.as<ICoreWebView2Controller2>();
        winrt::check_hresult(controller->put_IsVisible(FALSE));
        apply_color(system_dark_, background_);
        webview_stage_ = L"Controller bounds";
        resize();
        webview_stage_ = L"Browser settings";
        winrt::com_ptr<ICoreWebView2Settings> settings;
        winrt::check_hresult(web_->get_Settings(settings.put()));
        winrt::check_hresult(settings->put_AreHostObjectsAllowed(FALSE));
        winrt::check_hresult(settings->put_AreDevToolsEnabled(debug_build));
        winrt::check_hresult(settings->put_AreDefaultContextMenusEnabled(FALSE));
        winrt::check_hresult(settings->put_AreDefaultScriptDialogsEnabled(FALSE));
        winrt::check_hresult(settings->put_IsStatusBarEnabled(FALSE));
        auto settings3 = settings.as<ICoreWebView2Settings3>();
        winrt::check_hresult(settings3->put_AreBrowserAcceleratorKeysEnabled(FALSE));
        webview_stage_ = L"Autofill";
        const auto settings4 = settings.as<ICoreWebView2Settings4>();
        winrt::check_hresult(settings4->put_IsPasswordAutosaveEnabled(FALSE));
        winrt::check_hresult(settings4->put_IsGeneralAutofillEnabled(FALSE));
        // Only embedded resources load in WebView2. External URLs open in the system browser.
        webview_stage_ = L"SmartScreen";
        winrt::check_hresult(settings.as<ICoreWebView2Settings8>()->put_IsReputationCheckingRequired(FALSE));

        webview_stage_ = L"Resource filters";
        winrt::check_hresult(web_.as<ICoreWebView2_22>()->AddWebResourceRequestedFilterWithRequestSourceKinds(
            L"*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL, COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL));
        EventRegistrationToken token{};
        winrt::check_hresult(web_->add_WebResourceRequested(
            Callback<ICoreWebView2WebResourceRequestedEventHandler>(
                [this](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) {
                    try {
                        serve_resource(environment_.get(), args, options_.test_page ? options_.simulator_port : std::nullopt);
                        return S_OK;
                    } catch (...) {
                        winrt::com_ptr<ICoreWebView2WebResourceResponse> response;
                        const auto hr = environment_->CreateWebResourceResponse(
                            nullptr, 500, L"Resource error", L"", response.put());
                        return FAILED(hr) ? hr : args->put_Response(response.get());
                    }
                }).Get(), &token));

        const auto navigation = [this](bool frame) {
            return Callback<ICoreWebView2NavigationStartingEventHandler>(
                [this, frame](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) {
                    LPWSTR acquired = nullptr;
                    const auto result = args->get_Uri(&acquired);
                    if (FAILED(result)) return result;
                    const std::wstring_view url(acquired);
                    const bool allowed = url.starts_with(origin) ||
                        (frame && (url == L"about:blank" || url == L"about:srcdoc"));
                    const auto cancelled = args->put_Cancel(!allowed);
                    if (SUCCEEDED(cancelled) && allowed && !frame) {
                        ready_ = false;
                        delivered_reset_.reset();
                        retry_storage_ = std::exchange(startup_page_failed_, false);
                        mask_dismissed_ = false;
                        online_.reset();
                        resize();
                    }
                    if (SUCCEEDED(cancelled) && !allowed) {
                        BOOL redirected = FALSE;
                        if constexpr (debug_build) winrt::check_hresult(args->get_IsRedirected(&redirected));
                        external_navigation(url, redirected ? L"redirect" : frame ? L"frame" : L"main");
                    }
                    CoTaskMemFree(acquired);
                    return cancelled;
                });
        };
        winrt::check_hresult(web_->add_NavigationStarting(navigation(false).Get(), &token));
        winrt::check_hresult(web_->add_FrameNavigationStarting(navigation(true).Get(), &token));
        winrt::check_hresult(web_->add_NewWindowRequested(Callback<ICoreWebView2NewWindowRequestedEventHandler>(
            [this](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) {
                LPWSTR url = nullptr;
                const auto hr = args->get_Uri(&url);
                if (FAILED(hr)) return hr;
                if (!std::wstring_view(url).starts_with(origin)) external_navigation(url, L"popup");
                CoTaskMemFree(url);
                return args->put_Handled(TRUE);
            }).Get(), &token));
        winrt::check_hresult(web_->add_PermissionRequested(Callback<ICoreWebView2PermissionRequestedEventHandler>(
            [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) {
                return args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
            }).Get(), &token));

        winrt::check_hresult(web_->add_WebMessageReceived(
            Callback<ICoreWebView2WebMessageReceivedEventHandler>(
                [this](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) {
                    const auto source = resource_source(args);
                    if (!source.starts_with(origin)) return S_OK;
                    auto path = std::wstring_view(source).substr(origin.size());
                    path = path.substr(0, path.find_first_of(L"?#"));
                    auto allowed = options_.headless || tray_refreshing_ ? path == L"__atlas/headless/index.html" :
                        path.empty() || path == L"index.html";
                    if constexpr (debug_build) {
                        if (options_.test_page) allowed = path == L"__atlas/test/index.html";
                    }
                    if (!allowed) return S_OK;
                    LPWSTR raw = nullptr;
                    const auto hr = args->get_WebMessageAsJson(&raw);
                    if (FAILED(hr)) return hr;
                    const auto free = [](wchar_t* text) { CoTaskMemFree(text); };
                    const std::unique_ptr<wchar_t, decltype(free)> text(raw, free);
                    requests_.emplace_back(text.get());
                    PostMessageW(window_, wake_requests, 0, 0);
                    return S_OK;
                }).Get(), &token));
        winrt::check_hresult(web_->add_ProcessFailed(Callback<ICoreWebView2ProcessFailedEventHandler>(
            [this](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) {
                COREWEBVIEW2_PROCESS_FAILED_KIND kind{};
                const auto hr = args->get_ProcessFailedKind(&kind);
                if (SUCCEEDED(hr) && (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED ||
                                     kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED))
                    startup_error(E_FAIL);
                return S_OK;
            }).Get(), &token));
        auto url = std::wstring(origin);
        if (options_.headless || tray_refreshing_) url += L"__atlas/headless/index.html";
        else if constexpr (debug_build) {
            if (options_.test_page) url += L"__atlas/test/index.html?port=" + std::to_wstring(*options_.simulator_port);
            else if (options_.simulator_port) {
                url += L"?atlas-simulator=" + std::to_wstring(*options_.simulator_port);
                if (options_.simulator_test) url += L"&atlas-e2e=1";
            }
            else if (!options_.local_test.empty()) url += L"?atlas-local-test=" + options_.local_test;
        }
        webview_stage_ = L"Navigation";
        winrt::check_hresult(web_->Navigate(url.c_str()));
    }

    void startup_error(HRESULT status) {
        error_code_ = FAILED(status) ? status : E_FAIL;
        startup_failed_ = true;
        if (window_) PostMessageW(window_, fatal_window, 0, 0);
    }

    void launch_error() {
        if (tray_refreshing_) {
            OutputDebugStringW(L"Windows 托盘后台核心启动失败");
            webview_starting_ = false;
            finish_tray_refresh();
            return;
        }
        const auto missing = error_code_ == HRESULT_FROM_WIN32(ERROR_FILE_NOT_FOUND) ||
                             error_code_ == HRESULT_FROM_WIN32(ERROR_PRODUCT_UNINSTALLED);
        const wchar_t* installer = L"https://go.microsoft.com/fwlink/p/?LinkId=2124703";
        const auto message = missing
            ? std::wstring(L"SuperJLU Atlas 需要安装 Microsoft Edge WebView2 Runtime。是否打开 Evergreen Bootstrapper 下载链接？\n") + installer
            : L"无法启动 WebView2。请更新 WebView2 Runtime 后重试。错误码 " +
              std::to_wstring(static_cast<uint32_t>(error_code_)) + L"（" + webview_stage_ + L"）";
        if (!options_.mcp())
            atomic_write(root_ / (options_.headless ? L"error-headless.txt" : L"error.txt"), winrt::to_string(message));
        if (options_.headless) {
            Console::write(STD_ERROR_HANDLE, message + L"\n");
        } else if (options_.test_dir.empty()) {
            const auto answer = MessageBoxW(window_, message.c_str(), L"SuperJLU Atlas",
                                             MB_ICONERROR | (missing ? MB_YESNO : MB_OK));
            if (missing && answer == IDYES) open_url(installer);
        }
        quit(1);
    }

    void post(std::wstring_view text) {
        if (web_) winrt::check_hresult(web_->PostWebMessageAsJson(std::wstring(text).c_str()));
    }

    void event(JsonObject fields) {
        if (ready_) {
            post(object({{L"event", fields}}).Stringify());
            return;
        }
        const auto type = fields.GetNamedString(L"type");
        if (type == L"network" || type == L"colorScheme" || type == L"pause" || type == L"resume") {
            std::erase_if(pending_events_, [&type](const JsonObject& pending) {
                const auto previous = pending.GetNamedString(L"type");
                return previous == type || ((type == L"pause" || type == L"resume") &&
                    (previous == L"pause" || previous == L"resume"));
            });
        }
        pending_events_.push_back(fields);
    }

    void command(std::wstring_view name) {
        event(object({{L"type", str(L"command")}, {L"name", str(name)}}));
    }

    void external_navigation(std::wstring_view url, std::wstring_view kind) {
        if (!options_.headless && (url.starts_with(L"https://") || url.starts_with(L"http://"))) {
            if constexpr (debug_build) {
                if (options_.test_page || options_.simulator_test) {
                    test_external_.Append(object({{L"kind", str(kind)}, {L"url", str(url)}}));
                    return;
                }
            }
            external_urls_.emplace_back(url);
            PostMessageW(window_, open_external, 0, 0);
        }
    }

    void emit_link() {
        if (link_.empty()) return;
        event(object({{L"type", str(L"deepLink")}, {L"url", str(link_)}}));
        link_.clear();
    }

    void emit_network() {
        if (options_.headless) return;
        const auto profile = NetworkInformation::GetInternetConnectionProfile();
        const auto online = profile && profile.GetNetworkConnectivityLevel() == NetworkConnectivityLevel::InternetAccess;
        if (online_ == online) return;
        online_ = online;
        JsonObject network = object({{L"type", str(L"network")}, {L"online", boolean(online)}});
        if (profile && profile.IsWlanConnectionProfile()) network.Insert(L"kind", str(L"wifi"));
        else if (profile && profile.IsWwanConnectionProfile()) network.Insert(L"kind", str(L"cellular"));
        event(network);
    }

    void apply_color(bool dark, COLORREF background) {
        background_ = background;
        if (!options_.headless) {
            const BOOL enabled = dark;
            constexpr DWORD dark_title_bar = 20;
            DwmSetWindowAttribute(window_, dark_title_bar, &enabled, sizeof(enabled));
            InvalidateRect(window_, nullptr, TRUE);
            InvalidateRect(mask_, nullptr, TRUE);
        }
        if (controller2_) winrt::check_hresult(controller2_->put_DefaultBackgroundColor(browser_color(background)));
        if (web_) {
            winrt::com_ptr<ICoreWebView2Profile> profile;
            winrt::check_hresult(web_.as<ICoreWebView2_13>()->get_Profile(profile.put()));
            winrt::check_hresult(profile->put_PreferredColorScheme(dark ?
                COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK : COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT));
        }
    }

    void resize() {
        if (!controller_) return;
        RECT bounds{0, 0, 1, 1};
        if (!options_.headless) GetClientRect(window_, &bounds);
        winrt::check_hresult(controller_->put_Bounds(bounds));
        sync_visibility();
        if (mask_ && !mask_dismissed_) {
            SetWindowPos(mask_, HWND_TOP, 0, 0, bounds.right, bounds.bottom, SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }

    void sync_visibility() {
        if (!controller_ || options_.headless || tray_refreshing_) return;
        const bool visible = IsWindowVisible(window_) && !IsIconic(window_);
        winrt::check_hresult(controller_->put_IsVisible(visible));
        if (visible == webview_visible_) return;
        webview_visible_ = visible;
        const auto web = web_.as<ICoreWebView2_19>();
        winrt::check_hresult(web->put_MemoryUsageTargetLevel(visible ?
            COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL : COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW));
        if (!visible && !pending_workers_ && requests_.empty()) suspend_webview();
    }

    void suspend_webview() {
        if (!web_ || !ready_ || webview_visible_) return;
        winrt::check_hresult(web_.as<ICoreWebView2_3>()->TrySuspend(
            Callback<ICoreWebView2TrySuspendCompletedHandler>([](HRESULT, BOOL) { return S_OK; }).Get()));
    }

    void close_webview() {
        if (controller_) controller_->Close();
        web_ = nullptr;
        controller2_ = nullptr;
        controller_ = nullptr;
        environment_ = nullptr;
        ready_ = false;
        mask_dismissed_ = false;
        webview_visible_ = false;
        online_.reset();
    }

    void release_to_tray() {
        if (webview_starting_ || dispatching_ || pending_workers_ || !requests_.empty()) {
            release_requested_ = true;
            return;
        }
        release_requested_ = false;
        tray_only_ = true;
        close_webview();
        ShowWindow(window_, SW_HIDE);
        arm_tray_refresh();
    }

    void activate() {
        if (tray_refreshing_) {
            activate_after_refresh_ = true;
            return;
        }
        tray_only_ = false;
        KillTimer(window_, tray_refresh_timer);
        release_requested_ = false;
        ShowWindow(window_, IsIconic(window_) ? SW_RESTORE : SW_SHOW);
        SetForegroundWindow(window_);
        if (!controller_ && !webview_starting_) start_webview();
        sync_visibility();
        finish_hidden_work();
    }

    void mark_ready() {
        if (ready_) return;
        ready_ = true;
        startup_page_failed_ = false;
        dismiss_mask();
        const auto elapsed = (utc_now() - started_) / millis100ns;
        const auto line = first_ready_ ? "process_start_to_ui_ready_ms=" + std::to_string(elapsed) + "\n" :
            "webview_reopen_to_ui_ready_ms=" + std::to_string((utc_now() - webview_started_) / millis100ns) + "\n";
        first_ready_ = false;
        if (options_.headless) {
            const auto path = root_ / L"startup-headless.log";
            try {
                winrt::file_handle log(CreateFileW(path.c_str(), FILE_APPEND_DATA,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                    OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr));
                check_win(static_cast<bool>(log), L"io", path.c_str());
                const auto entry = std::to_string(GetCurrentProcessId()) + " " + line;
                write_all(log.get(), {reinterpret_cast<const BYTE*>(entry.data()), entry.size()});
            } catch (const HostError& error) {
                OutputDebugStringW(windows_error(error).c_str());
            }
        } else atomic_write(root_ / L"startup.log", line);
        OutputDebugStringA(line.c_str());
        if (!options_.headless) {
            atomic_write(root_ / L"webview-startup.log",
                "environment_ms=" + std::to_string((environment_ready_ - webview_started_) / millis100ns) +
                "\ncontroller_ms=" + std::to_string((controller_ready_ - environment_ready_) / millis100ns) +
                "\npage_ms=" + std::to_string((utc_now() - controller_ready_) / millis100ns) + "\n");
        }
        sync_visibility();
        if (!options_.headless) update_badge();
        auto pending = std::exchange(pending_events_, {});
        for (const auto& payload : pending) event(payload);
        emit_network();
    }

    void dismiss_mask() {
        mask_dismissed_ = true;
        if (mask_) ShowWindow(mask_, SW_HIDE);
    }

    void mark_failed(const JsonArray& args) {
        const auto phase = args.GetStringAt(0);
        require(phase == L"host" || phase == L"core-load" || phase == L"init" || phase == L"render",
                L"denied", L"未知的启动阶段");
        const auto reason = args.Size() > 1 ? args.GetStringAt(1) : winrt::hstring{};
        require(reason.size() <= 32 && (reason.empty() || (reason[0] >= L'a' && reason[0] <= L'z' &&
            std::wstring_view(reason).find_first_not_of(L"abcdefghijklmnopqrstuvwxyz0123456789-") ==
            std::wstring_view::npos)), L"denied", L"无效的启动错误代码");
        startup_page_failed_ = true;
        dismiss_mask();
        const auto line = "ui_failed=" + winrt::to_string(phase) + " " + winrt::to_string(reason) + "\n";
        atomic_write(root_ / L"startup-failed.log", line);
        OutputDebugStringA(line.c_str());
    }

    void update_badge() {
        if (taskbar_ready_ && badge_) set_badge(window_, *badge_);
    }

    static std::optional<uint64_t> publication_basis(const JsonArray& args) {
        const auto basis = arg(args, 1);
        if (basis.ValueType() == JsonValueType::Null) return std::nullopt;
        const auto value = basis.GetNumber();
        require(value >= 0 && value <= static_cast<double>(max_store_revision) &&
                std::trunc(value) == value, L"denied", L"无效的发布修订号");
        return static_cast<uint64_t>(value);
    }

    bool restore_snapshot() {
        bool restored = false;
        storage_.use_cache(L"snapshot", generation_, [&](const auto& saved, const auto&) {
            try {
                if (saved.ValueType() != JsonValueType::Null) {
                    const auto snapshot = saved.GetObject();
                    const auto next = tray_refresh_time(snapshot);
                    tray_->publish(snapshot);
                    tray_refresh_due_ = next;
                    restored = true;
                }
            } catch (const HostError& error) {
                OutputDebugStringW(error.message.c_str());
            } catch (const winrt::hresult_error& error) {
                OutputDebugStringW(error.message().c_str());
            }
            if (!restored) tray_->clear_snapshot();
        });
        return restored;
    }

    void reconcile_tray() {
        if (!tray_ || storage_error_ || !storage_complete_) return;
        const auto snapshot = restore_snapshot();
        const auto reminders = reconcile_notifications();
        if (!snapshot || !reminders) tray_refresh_due_ = utc_now();
        arm_tray_refresh();
    }

    bool reconcile_notifications() {
        return reminders_.reconcile([this](const auto& active) {
            if (tray_->packaged()) storage_.revoke_reminder_toasts(generation_, active, Tray::revoke_toast);
            else tray_->retain_balloon(active);
            arm_notification();
        });
    }

    void retract_toasts() {
        if (!tray_ || !tray_->packaged() || storage_error_) return;
        try {
            storage_.revoke_toasts(Tray::revoke_toast);
        } catch (const HostError& error) {
            OutputDebugStringW(error.message.c_str());
        } catch (const winrt::hresult_error& error) {
            OutputDebugStringW(error.message().c_str());
        } catch (const fs::filesystem_error& error) {
            OutputDebugStringA(error.what());
        }
    }

    void refresh_tray_tip() {
        if (!tray_ || storage_error_) return;
        if (!storage_.while_current(generation_, [&] { tray_->refresh(); }))
            apply_storage_reset(storage_.reset_state());
    }

    void arm_at(UINT_PTR timer, uint64_t due, uint64_t now) {
        KillTimer(window_, timer);
        if (!due) return;
        const auto delay = due > now ? (due - now + millis100ns - 1) / millis100ns : 0;
        check_win(SetTimer(window_, timer, static_cast<UINT>(
                    std::clamp<uint64_t>(delay, USER_TIMER_MINIMUM, USER_TIMER_MAXIMUM)), nullptr) != 0,
                  L"io", L"登记托盘计时失败");
    }

    void arm_tray_refresh() {
        if (tray_only_ && !tray_refreshing_)
            arm_at(tray_refresh_timer, storage_complete_ ? tray_refresh_due_ : 0, utc_now());
    }

    void refresh_tray() {
        const auto now = utc_now();
        if (!tray_only_ || tray_refreshing_ || !tray_refresh_due_ || !storage_complete_) return;
        if (tray_refresh_due_ > now) {
            arm_tray_refresh();
            return;
        }
        KillTimer(window_, tray_refresh_timer);
        tray_refresh_due_ = 0;
        tray_refreshing_ = true;
        tray_refresh_started_ = utc_now();
        start_webview();
    }

    void finish_tray_refresh() {
        close_webview();
        tray_refreshing_ = false;
        tray_refresh_done_ = false;
        if (std::exchange(activate_after_refresh_, false)) activate();
        else arm_tray_refresh();
    }

    void arm_notification() {
        const auto now = utc_now();
        const auto lead = tray_->packaged() ? toast_schedule_lead : 0;
        arm_at(notification_timer, reminders_.next(now, lead), now);
    }

    void send_due() {
        if (!tray_ || storage_error_) return;
        apply_storage_reset(storage_.reset_state());
        if (!storage_complete_) return;
        const auto lead = tray_->packaged() ? toast_schedule_lead : 0;
        reminders_.deliver(utc_now(), [this](const auto& item) {
            try {
                return tray_->try_show(item, [this](auto marker, auto id) {
                    storage_.remember_toast(generation_, marker, id);
                });
            } catch (const HostError& error) {
                OutputDebugStringW(windows_error(error).c_str());
            } catch (const winrt::hresult_error& error) {
                OutputDebugStringW(error.message().c_str());
            }
            return false;
        }, [this] { arm_notification(); }, lead);
    }

    void expire_clipboard() {
        if (!clipboard_expiry_) return;
        const auto now = utc_now();
        const auto [deadline, sequence] = *clipboard_expiry_;
        if (now >= deadline && clipboard_clear(window_, sequence)) {
            KillTimer(window_, clipboard_timer);
            clipboard_expiry_.reset();
            return;
        }
        const auto delay = now < deadline ? (deadline - now + millis100ns - 1) / millis100ns : 100;
        check_win(SetTimer(window_, clipboard_timer, static_cast<UINT>(
                    std::clamp<uint64_t>(delay, USER_TIMER_MINIMUM, USER_TIMER_MAXIMUM)), nullptr) != 0,
                  L"io", L"登记剪贴板清除失败");
    }

    IJsonValue native_call(std::wstring_view op, const JsonArray& args, std::optional<StorageReset>& read_reset) {
        if (op == L"info") {
            if (std::exchange(retry_storage_, false) && storage_error_) recover_storage();
            return app_info(options_.headless, debug_build);
        }
        if (op == L"store.clearAll") {
            require(!options_.mcp(), L"denied", L"MCP 档案为只读");
            storage_.clear_for_user(options_.test_dir.empty() ? package_family() : std::wstring{});
            storage_error_.reset();
            apply_storage_reset(storage_.reset_state());
            return nil();
        }
        if (op.starts_with(L"store.") && storage_error_) throw *storage_error_;
        if (op == L"prefs.get") return storage_.get(args.GetStringAt(0), false);
        if (op == L"store.set" || op == L"prefs.set") {
            storage_.set(args.GetStringAt(0), args.GetAt(1), op == L"store.set");
        } else if (op == L"store.delete") storage_.remove(args.GetStringAt(0));
        else if (op == L"store.getVersioned" || op == L"store.get") {
            const auto record = storage_.get_versioned(args.GetStringAt(0), &read_reset.emplace());
            if (op == L"store.get") return record.value;
            return object({{L"value", record.value}, {L"rev", num(static_cast<double>(record.revision))}});
        } else if (op == L"store.compareAndSet") {
            const auto expected = args.GetNumberAt(1);
            require(expected >= 0 && expected <= static_cast<double>(max_store_revision) &&
                    std::trunc(expected) == expected, L"denied", L"无效的存档修订号");
            const auto next = storage_.compare_and_set(args.GetStringAt(0), static_cast<uint64_t>(expected), args.GetAt(2));
            return next ? num(static_cast<double>(*next)) : nil();
        } else if (op == L"store.list") return storage_.list(&read_reset.emplace());
        else if (op == L"legacy.list") {
            const auto reset = storage_.reset_state();
            return reset.generation || reset.pending ? JsonArray() : storage_.list_legacy();
        }
        else if (op == L"legacy.read") return storage_.read_legacy(args.GetStringAt(0));
        else if (op == L"image.decodeGray") {
            const auto opts = arg(args, 1);
            return decode_gray(args.GetStringAt(0), opts.ValueType() == JsonValueType::Object &&
                opts.GetObject().GetNamedString(L"mask", L"") == L"rgb-lt-50");
        }
        else if (op == L"ui.ready") mark_ready();
        else if (op == L"ui.failed") mark_failed(args);
        else if (op == L"ui.setChrome") {
            const auto chrome = args.GetObjectAt(0);
            const auto scheme = chrome.GetNamedString(L"colorScheme");
            require(scheme == L"dark" || scheme == L"light", L"denied", L"未知的界面主题");
            apply_color(scheme == L"dark", parse_color(chrome.GetNamedString(L"background")));
        } else if (op == L"open.url") {
            require(!options_.headless, L"unsupported", L"无窗口模式不能打开系统浏览器");
            if (arg(args, 1).ValueType() == JsonValueType::Object)
                require(!args.GetObjectAt(1).GetNamedBoolean(L"preferInApp", false),
                        L"unsupported", L"Windows 仅支持在系统浏览器中打开链接");
            open_url(args.GetStringAt(0));
        } else if (op == L"clipboard.read") return str(clipboard_read(window_));
        else if (op == L"clipboard.clear") clipboard_clear(window_);
        else if (op == L"clipboard.write") {
            bool sensitive = false;
            double seconds = 0;
            if (arg(args, 1).ValueType() == JsonValueType::Object) {
                const auto opts = args.GetObjectAt(1);
                sensitive = opts.GetNamedBoolean(L"sensitive", false);
                seconds = opts.GetNamedNumber(L"expireSeconds", 0);
                require(seconds >= 0 && seconds < static_cast<double>(UINT64_MAX / 10'000'000ULL),
                        L"denied", L"剪贴板过期时间无效");
            }
            const auto sequence = clipboard_write(window_, args.GetStringAt(0), sensitive);
            KillTimer(window_, clipboard_timer);
            clipboard_expiry_.reset();
            if (seconds > 0) {
                const auto ticks = static_cast<uint64_t>(seconds * 10'000'000);
                const auto now = utc_now();
                clipboard_expiry_ = {now + std::min(ticks, UINT64_MAX - now), sequence};
                expire_clipboard();
            }
        } else if (op == L"widget.publish" || op == L"notify.schedule") {
            require(!options_.mcp(), L"denied", L"MCP 档案为只读");
            if (storage_error_) throw *storage_error_;
            apply_storage_reset(storage_.reset_state());
            const auto basis = publication_basis(args);
            if (op == L"widget.publish") {
                const auto snapshot = args.GetObjectAt(0);
                Tray::validate_snapshot(snapshot);
                tray_refresh_time(snapshot);
                storage_.set_cache(L"snapshot", snapshot, view_generation_, basis);
                if (tray_ && restore_snapshot()) arm_tray_refresh();
            } else {
                require(basis || view_generation_ == generation_, L"io", L"本地存储已重置，旧托盘提醒未保存");
                reminders_.replace(args.GetArrayAt(0), basis);
                if (tray_) reconcile_notifications();
            }
        } else if (options_.headless) return headless_call(op, args);
        else if (op == L"file.save") return save_file(window_, args.GetObjectAt(0));
        else if (op == L"file.pick") return pick_file(window_, args.GetObjectAt(0));
        else if (op == L"notify.permission") return str(tray_->notification_allowed() ? L"granted" : L"denied");
        else if (op == L"notify.show") {
            require(storage_.while_current(view_generation_, [&] {
                tray_->show(args.GetObjectAt(0), [this](auto marker, auto id) {
                    storage_.remember_toast(view_generation_, marker, id);
                });
            }),
                    L"io", L"本地存储已重置，旧托盘通知未发送");
        } else if (tray_refreshing_ && op == L"stdio.args") return object({{L"tray", boolean(true)}});
        else if (tray_refreshing_ && op == L"tray.refresh.complete") {
            const auto ok = arg(args, 0).ValueType() == JsonValueType::Null;
            if (!ok) {
                OutputDebugStringW(args.GetStringAt(0).c_str());
                tray_refresh_due_ = utc_now() + tray_tick_ms * millis100ns;
            }
            if constexpr (debug_build) {
                if (options_.local_test == L"tray" || options_.local_test == L"tray-measure")
                    atomic_write(root_ / L"tray-test-complete.json",
                        utf8(object({{L"ok", boolean(ok)}, {L"error", arg(args, 0)},
                            {L"elapsedMs", num(static_cast<double>(utc_now() - tray_refresh_started_) / millis100ns)}})));
                if (options_.local_test == L"tray-measure")
                    PostMessageW(window_, WM_CLOSE, ok ? 0 : 1, 1);
            }
            tray_refresh_done_ = true;
        }
        else if (op == L"ui.setBadge") {
            const auto count = args.GetNumberAt(0);
            require(count >= 0 && count <= INT_MAX && std::trunc(count) == count, L"denied", L"无效的角标数量");
            badge_ = static_cast<int>(count);
            update_badge();
        } else if (debug_build && (options_.test_page || options_.simulator_test || !options_.local_test.empty()) &&
                   op == L"test.complete") {
            complete_test(args.GetObjectAt(0));
        } else if (debug_build && options_.test_page && op == L"test.maskVisible") {
            return boolean(IsWindowVisible(mask_) != FALSE);
        } else if (debug_build && (options_.test_page || options_.simulator_test) && op == L"test.navigation") {
            return object({{L"info", test_info_}, {L"external", test_external_}});
#if ATLAS_DEBUG_BRIDGE
        } else if (options_.simulator_test && op == L"test.balloonAfterReset") {
            const auto item = object({{L"title", str(L"离线测试")}, {L"body", str(L"测试托盘气泡")}});
            tray_->show(item, {});
            tray_->show(item, {});
            storage_.clear_for_user();
            window_message(tray_message, 0, NIN_BALLOONTIMEOUT);
            return boolean(tray_->balloon_pending_for_test());
#endif
        } else if (debug_build && (options_.local_test == L"storage" || options_.local_test == L"resident-reset") &&
                   op == L"test.checkpoint") {
            atomic_write(root_ / L"storage-checkpoint.json", "{}");
        } else if (debug_build && options_.local_test == L"storage" && op == L"test.rescanned") {
            atomic_write(root_ / L"rescan-checkpoint.json", "{}");
        } else fail(L"unsupported", L"此 Windows 宿主不支持该操作");
        return nil();
    }

    IJsonValue headless_call(std::wstring_view op, const JsonArray& args) {
        if (op == L"stdio.args") return object({{L"argv", options_.argv}, {L"csvEnv", csv_environment()}});
        if (op == L"stdio.readFile") {
            const auto file = read_file(fs::path(std::wstring_view(args.GetStringAt(0))));
            require(file.has_value(), L"not_found", L"找不到输入文件");
            return str(base64(*file));
        }
        if (op == L"stdio.writeFile")
            atomic_write(fs::absolute(fs::path(std::wstring_view(args.GetStringAt(0)))),
                         winrt::to_string(args.GetStringAt(1)));
        else if (op == L"stdio.out") Console::write(STD_OUTPUT_HANDLE, args.GetStringAt(0));
        else if (op == L"stdio.err") Console::write(STD_ERROR_HANDLE, args.GetStringAt(0));
        else if (op == L"stdio.exit") {
            const auto code = args.GetNumberAt(0);
            require(code >= 0 && code <= INT_MAX && std::trunc(code) == code, L"denied", L"无效的退出码");
            PostMessageW(window_, WM_CLOSE, static_cast<WPARAM>(code), 0);
        } else fail(L"unsupported", L"无窗口模式不支持该操作");
        return nil();
    }

    void submit(const IJsonValue& id, std::function<IJsonValue()> run) {
        auto* work = new Work{worker_replies_, std::wstring(id.Stringify()), std::move(run)};
        if (!TrySubmitThreadpoolCallback(Work::invoke, work, nullptr)) {
            const auto error = GetLastError();
            delete work;
            SetLastError(error);
            check_win(false, L"io", L"提交后台任务失败");
        }
        ++pending_workers_;
    }

    void drain_requests() {
        if (dispatching_) return;
        dispatching_ = true;
        while (!requests_.empty()) {
            const auto envelope = std::move(requests_.front());
            requests_.pop_front();
            JsonObject message{nullptr};
            if (!JsonObject::TryParse(envelope, message) || !message.HasKey(L"id")) continue;
            const auto id = message.GetNamedValue(L"id");
            if (id.ValueType() != JsonValueType::String && id.ValueType() != JsonValueType::Number) continue;
            bool asynchronous = false;
            std::optional<StorageReset> read_reset;
            auto response = reply(id, [&]() -> IJsonValue {
                const auto op = message.GetNamedString(L"op");
                const auto args = message.GetNamedArray(L"args");
                if constexpr (debug_build) {
                    if (options_.test_page && op == L"info" && id.ValueType() == JsonValueType::String)
                        test_info_.Append(id);
                }
                if (op == L"http.request") {
                    require(!tray_refreshing_ && options_.local_test.empty() && !options_.local_cli,
                            L"denied", L"此模式只读取本地数据");
                    const auto start = SteadyClock::now();
                    const auto request = std::wstring(args.GetObjectAt(0).Stringify());
                    const auto port = debug_build ? options_.simulator_port : std::nullopt;
                    submit(id, [request, start, port] { return http_request(JsonObject::Parse(request), port, start); });
                    asynchronous = true;
                    return nil();
                }
                if (options_.headless && op == L"stdio.read") {
                    require(!stdin_reading_, L"denied", L"已有标准输入读取任务");
                    const auto secret = args.GetBooleanAt(0);
                    submit(id, [console = console_, secret] { return console->read(secret); });
                    stdin_reading_ = std::wstring(id.Stringify());
                    asynchronous = true;
                    return nil();
                }
                return native_call(op, args, read_reset);
            });
            if (!asynchronous) {
                if (read_reset && response.GetNamedBoolean(L"ok") && !options_.mcp()) {
                    apply_storage_reset(*read_reset);
                    if (const auto reset_event = prepare_reset_event(*read_reset))
                        response.Insert(L"before", *reset_event);
                    view_generation_ = read_reset->generation;
                }
                post(response.Stringify());
            }
        }
        dispatching_ = false;
        finish_hidden_work();
    }

    void drain_worker() {
        for (const auto& item : worker_replies_->take()) {
            if (stdin_reading_ && JsonObject::Parse(item).GetNamedValue(L"id").Stringify() == *stdin_reading_)
                stdin_reading_.reset();
            --pending_workers_;
            post(item);
        }
        finish_hidden_work();
    }

    void finish_hidden_work() {
        if (dispatching_ || pending_workers_ || !requests_.empty()) return;
        if (tray_refresh_done_) finish_tray_refresh();
        else if (release_requested_) release_to_tray();
        else if (!options_.headless && !options_.test_page && !IsWindowVisible(window_)) suspend_webview();
    }

    std::optional<JsonObject> prepare_reset_event(const StorageReset& reset) {
        if (!reset.complete || reset.reason.empty() ||
                (delivered_reset_ && *delivered_reset_ == reset.generation) ||
                (!reset.pending && (!ready_ || reset.generation == view_generation_))) return std::nullopt;
        delivered_reset_ = reset.generation;
        return object({{L"type", str(L"storageReset")}, {L"reason", str(reset.reason)}});
    }

    void apply_storage_reset(const StorageReset& reset) {
        if (reset.generation < generation_ ||
                (reset.generation == generation_ && storage_complete_ == reset.complete)) return;
        const auto new_generation = reset.generation != generation_;
        generation_ = reset.generation;
        storage_complete_ = reset.complete;
        if (tray_ && (new_generation || !reset.complete)) {
            tray_->reset();
            reminders_.reset(generation_);
            retract_toasts();
            badge_ = 0;
            update_badge();
            arm_notification();
            tray_refresh_due_ = 0;
            arm_tray_refresh();
        }
        if (tray_ && storage_complete_) {
            if (reset.reason.empty()) storage_error_.reset();
            tray_refresh_due_ = utc_now();
            arm_tray_refresh();
        }
    }

    void emit_store_changes(bool notified) {
        const auto changed = store_changes_->take(notified);
        if (changed.reset) {
            apply_storage_reset(*changed.reset);
            if (changed.reset->complete && ready_ && web_ && !tray_refreshing_) {
                if (!webview_visible_) winrt::check_hresult(web_.as<ICoreWebView2_3>()->Resume());
                if (const auto payload = prepare_reset_event(*changed.reset)) {
                    view_generation_ = changed.reset->generation;
                    event(*payload);
                }
            }
        }
        if (changed.tray || !changed.names.empty()) reconcile_tray();
        JsonArray names;
        for (const auto& name : changed.names) {
            if (tray_only_ && name == L"core_state") {
                tray_refresh_due_ = utc_now();
                arm_tray_refresh();
            }
            names.Append(str(name));
        }
        if (names.Size() && web_ && !tray_refreshing_)
            event(object({{L"type", str(L"storeChanged")}, {L"names", names}}));
    }

    void complete_test(const JsonObject& result) {
        test_result_ = result;
        winrt::com_ptr<IStream> stream;
        winrt::check_hresult(CreateStreamOnHGlobal(nullptr, TRUE, stream.put()));
        winrt::check_hresult(web_->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, stream.get(),
            Callback<ICoreWebView2CapturePreviewCompletedHandler>([this, stream](HRESULT hr) {
                try {
                    winrt::check_hresult(hr);
                    STATSTG stat{};
                    winrt::check_hresult(stream->Stat(&stat, STATFLAG_NONAME));
                    winrt::check_hresult(stream->Seek({}, STREAM_SEEK_SET, nullptr));
                    Bytes bytes(static_cast<size_t>(stat.cbSize.QuadPart));
                    ULONG read = 0;
                    winrt::check_hresult(stream->Read(bytes.data(), static_cast<ULONG>(bytes.size()), &read));
                    require(read == bytes.size(), L"io", L"WebView2 截图不完整");
                    atomic_write(root_ / L"testpage.png", bytes);
                    atomic_write(root_ / L"self-test.json", utf8(test_result_));
                    PostMessageW(window_, WM_CLOSE, test_result_.GetNamedBoolean(L"ok") ? 0 : 1, 1);
                } catch (const winrt::hresult_error& error) {
                    startup_error(error.code());
                } catch (...) {
                    startup_error(E_FAIL);
                }
                return S_OK;
            }).Get()));
    }

    void quit(int code) {
        tray_.reset();
        if (window_created_) ResetEvent(window_created_.get());
        DestroyWindow(window_);
        PostQuitMessage(code);
    }

    LRESULT window_message(UINT message, WPARAM wparam, LPARAM lparam) {
        switch (message) {
        case WM_PAINT: {
            PAINTSTRUCT paint{};
            BeginPaint(window_, &paint);
            SetDCBrushColor(paint.hdc, background_);
            FillRect(paint.hdc, &paint.rcPaint, static_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
            EndPaint(window_, &paint);
            return 0;
        }
        case WM_ERASEBKGND: return 1;
        case WM_GETMINMAXINFO: {
            auto* sizing = reinterpret_cast<MINMAXINFO*>(lparam);
            const auto dpi = GetDpiForWindow(window_);
            sizing->ptMinTrackSize = {MulDiv(SJ_LAYOUT_WINDOW_MIN_WIDTH, dpi, 96),
                                      MulDiv(SJ_LAYOUT_WINDOW_MIN_HEIGHT, dpi, 96)};
            return 0;
        }
        case WM_SIZE:
            resize();
            return 0;
        case WM_SHOWWINDOW:
            if (!wparam && controller_) controller_->put_IsVisible(FALSE);
            break;
        case WM_MOVE:
        case WM_MOVING:
            if (controller_) controller_->NotifyParentWindowPositionChanged();
            break;
        case WM_DPICHANGED: {
            const auto area = reinterpret_cast<const RECT*>(lparam);
            SetWindowPos(window_, nullptr, area->left, area->top, area->right - area->left,
                         area->bottom - area->top, SWP_NOZORDER | SWP_NOACTIVATE);
            return 0;
        }
        case WM_SETTINGCHANGE: {
            const auto dark = system_dark();
            if (dark != system_dark_) {
                system_dark_ = dark;
                if (!ready_) apply_color(dark, dark ? dark_background : light_background);
                event(object({{L"type", str(L"colorScheme")}, {L"value", str(dark ? L"dark" : L"light")}}));
            }
            break;
        }
        case WM_POWERBROADCAST:
            if (wparam == PBT_APMSUSPEND) event(object({{L"type", str(L"pause")}}));
            if (wparam == PBT_APMRESUMEAUTOMATIC) {
                refresh_tray_tip();
                send_due();
                event(object({{L"type", str(L"resume")}}));
            }
            return TRUE;
        case WM_ACTIVATE:
            event(object({{L"type", str(LOWORD(wparam) != WA_INACTIVE ? L"resume" : L"pause")}}));
            break;
        case WM_COPYDATA: {
            const auto* data = reinterpret_cast<const COPYDATASTRUCT*>(lparam);
            if (data->dwData != app_link || data->cbData < sizeof(wchar_t) || data->cbData % sizeof(wchar_t))
                return FALSE;
            const auto link = std::wstring_view(static_cast<const wchar_t*>(data->lpData),
                                                data->cbData / sizeof(wchar_t) - 1);
            if (!link.starts_with(L"superjlu://")) return FALSE;
            link_ = link;
            emit_link();
            return TRUE;
        }
        case WM_TIMER:
            if (wparam == tray_timer && tray_) {
                const auto now = utc_now();
                refresh_tray_tip();
                retract_toasts();
                if (tray_refresh_due_ && tray_refresh_due_ <= now) refresh_tray();
                if (!storage_error_ && quarantine_prune_due_ <= now) {
                    storage_.expire_quarantine();
                    quarantine_prune_due_ = now + day_ticks;
                }
                finish_hidden_work();
            }
            if (wparam == notification_timer) send_due();
            if (wparam == clipboard_timer) expire_clipboard();
            if (wparam == tray_refresh_timer) refresh_tray();
            return 0;
        case WM_TIMECHANGE:
            refresh_tray_tip();
            if (tray_ && !storage_error_) reconcile_notifications();
            arm_tray_refresh();
            return 0;
        case WM_MEASUREITEM:
            if (tray_ && tray_->measure(*reinterpret_cast<MEASUREITEMSTRUCT*>(lparam))) return TRUE;
            break;
        case WM_DRAWITEM:
            if (tray_ && tray_->draw(*reinterpret_cast<const DRAWITEMSTRUCT*>(lparam))) return TRUE;
            break;
        case tray_message:
            if (LOWORD(lparam) == WM_CONTEXTMENU) {
                switch (tray_->menu()) {
                case 1: activate(); command(L"open-tab:schedule"); break;
                case 2: activate(); command(L"sync"); break;
                case 3: quit(0); break;
                case tray_only_command: release_to_tray(); break;
                case startup_command: tray_->toggle_startup(); break;
                }
            }
            if (LOWORD(lparam) == NIN_SELECT || LOWORD(lparam) == NIN_KEYSELECT) activate();
            if (LOWORD(lparam) == NIN_BALLOONSHOW || LOWORD(lparam) == NIN_BALLOONHIDE ||
                LOWORD(lparam) == NIN_BALLOONTIMEOUT || LOWORD(lparam) == NIN_BALLOONUSERCLICK) {
                std::wstring clicked;
                const auto current = storage_.while_current(generation_, [&] {
                    clicked = tray_->balloon_event(LOWORD(lparam));
                    if (LOWORD(lparam) != NIN_BALLOONSHOW) tray_->advance_balloons();
                });
                if (!current) apply_storage_reset(storage_.reset_state());
                if (current && LOWORD(lparam) == NIN_BALLOONUSERCLICK) {
                    link_ = std::move(clicked);
                    activate();
                    emit_link();
                }
                if (LOWORD(lparam) != NIN_BALLOONSHOW) send_due();
            }
            return 0;
        case wake_requests: drain_requests(); return 0;
        case wake_worker: drain_worker(); return 0;
        case activate_window: activate(); return 0;
        case network_changed: emit_network(); return 0;
        case text_scale_changed: event(object({{L"type", str(L"resume")}})); return 0;
        case fatal_window: launch_error(); return 0;
        case open_external: {
            if (external_urls_.empty()) return 0;
            auto url = std::move(external_urls_.front());
            external_urls_.pop_front();
            open_url(url);
            return 0;
        }
        case WM_COMMAND:
            if (LOWORD(wparam) == tray_only_command) {
                release_to_tray();
                return 0;
            }
            if (LOWORD(wparam) == startup_command && tray_) {
                tray_->toggle_startup();
                return 0;
            }
            break;
        case WM_CLOSE:
            if (!options_.headless && !lparam && tray_ && tray_->available()) {
                ShowWindow(window_, SW_HIDE);
                sync_visibility();
            }
            else quit(static_cast<int>(wparam));
            return 0;
        default:
            if (message == taskbar_created_ && tray_) {
                tray_->add();
                if (!storage_error_ && !storage_.while_current(generation_, [&] { tray_->advance_balloons(); }))
                    apply_storage_reset(storage_.reset_state());
                refresh_tray_tip();
                send_due();
            }
            if (message == taskbar_button_created_) {
                taskbar_ready_ = true;
                update_badge();
            }
            break;
        }
        return DefWindowProcW(window_, message, wparam, lparam);
    }

    static LRESULT CALLBACK mask_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
        if (message == WM_NCCREATE) {
            const auto self = reinterpret_cast<const CREATESTRUCTW*>(lparam)->lpCreateParams;
            SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
        }
        if (message == WM_PAINT) {
            const auto* self = reinterpret_cast<App*>(GetWindowLongPtrW(window, GWLP_USERDATA));
            PAINTSTRUCT paint{};
            BeginPaint(window, &paint);
            SetDCBrushColor(paint.hdc, self->background_);
            FillRect(paint.hdc, &paint.rcPaint, static_cast<HBRUSH>(GetStockObject(DC_BRUSH)));
            EndPaint(window, &paint);
            return 0;
        }
        return DefWindowProcW(window, message, wparam, lparam);
    }

    static LRESULT CALLBACK window_proc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
        auto* self = reinterpret_cast<App*>(GetWindowLongPtrW(window, GWLP_USERDATA));
        if (message == WM_NCCREATE) {
            self = static_cast<App*>(reinterpret_cast<CREATESTRUCTW*>(lparam)->lpCreateParams);
            self->window_ = window;
            SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(self));
        }
        if (!self) return DefWindowProcW(window, message, wparam, lparam);
        try {
            return self->window_message(message, wparam, lparam);
        } catch (const HostError& error) {
            OutputDebugStringW(windows_error(error).c_str());
        } catch (const winrt::hresult_error& error) {
            OutputDebugStringW(error.message().c_str());
        } catch (const std::exception&) {
            OutputDebugStringW(L"SuperJLU Atlas Windows message error");
        }
        return DefWindowProcW(window, message, wparam, lparam);
    }

    Options options_;
    fs::path root_;
    Storage storage_;
    std::optional<StoreChanges> store_changes_;
    ReminderPlan reminders_;
    std::optional<HostError> storage_error_;
    uint64_t generation_ = 0;
    bool storage_complete_ = true;
    uint64_t view_generation_ = 0;
    std::optional<uint64_t> delivered_reset_;
    bool startup_page_failed_ = false;
    bool retry_storage_ = false;
    uint64_t quarantine_prune_due_ = 0;
    bool tray_only_;
    bool tray_refreshing_ = false;
    bool tray_refresh_done_ = false;
    bool activate_after_refresh_ = false;
    uint64_t tray_refresh_due_ = 0;
    uint64_t tray_refresh_started_ = 0;
    HWND window_ = nullptr;
    HWND mask_ = nullptr;
    bool system_dark_;
    COLORREF background_;
    bool ready_ = false;
    bool first_ready_ = true;
    bool startup_failed_ = false;
    bool window_ready_ = false;
    bool webview_starting_ = false;
    bool webview_visible_ = false;
    bool release_requested_ = false;
    bool mask_dismissed_ = false;
    bool dispatching_ = false;
    bool taskbar_ready_ = false;
    UINT taskbar_created_ = 0;
    UINT taskbar_button_created_ = 0;
    HRESULT error_code_ = E_FAIL;
    const wchar_t* webview_stage_ = L"Environment";
    uint64_t started_ = 0;
    uint64_t webview_started_ = 0;
    uint64_t environment_ready_ = 0;
    uint64_t controller_ready_ = 0;
    size_t pending_workers_ = 0;
    std::wstring link_;
    std::optional<bool> online_;
    std::optional<int> badge_;
    std::optional<std::wstring> stdin_reading_;
    std::optional<std::pair<uint64_t, DWORD>> clipboard_expiry_;
    winrt::event_token network_token_{};
    winrt::Windows::UI::ViewManagement::UISettings ui_settings_;
    winrt::Windows::UI::ViewManagement::UISettings::TextScaleFactorChanged_revoker text_scale_subscription_;
    winrt::handle window_created_;
    winrt::handle instance_;
    std::unique_ptr<Tray> tray_;
    std::shared_ptr<Console> console_;
    std::shared_ptr<WorkerReplies> worker_replies_;
    std::deque<std::wstring> requests_;
    std::deque<std::wstring> external_urls_;
    std::vector<JsonObject> pending_events_;
    JsonObject test_result_{nullptr};
    JsonArray test_info_;
    JsonArray test_external_;
    winrt::com_ptr<ICoreWebView2Environment> environment_;
    winrt::com_ptr<ICoreWebView2Controller> controller_;
    winrt::com_ptr<ICoreWebView2Controller2> controller2_;
    winrt::com_ptr<ICoreWebView2> web_;
};

Options options() {
    int count = 0;
    const std::unique_ptr<LPWSTR, decltype(&LocalFree)> argv(
        CommandLineToArgvW(GetCommandLineW(), &count), LocalFree);
    check_win(static_cast<bool>(argv), L"io", L"读取命令行参数失败");
    const auto values = argv.get();
    Options result;
    if (packaged_app()) {
        using namespace winrt::Windows::ApplicationModel;
        using namespace winrt::Windows::ApplicationModel::Activation;
        if (const auto activated = AppInstance::GetActivatedEventArgs()) {
            if (activated.Kind() == ActivationKind::StartupTask) {
                result.start_in_tray = true;
                return result;
            }
            if (activated.Kind() == ActivationKind::Protocol) {
                result.link = activated.as<ProtocolActivatedEventArgs>().Uri().AbsoluteUri();
                return result;
            }
        }
    }
    if (count == 1) return result;
    const std::wstring_view first(values[1]);
    if constexpr (debug_build) {
        if (first == L"--local-test" || first == L"--local-cli") {
            require(count >= 4, L"denied", L"本地测试需要输出目录和测试项目");
            result.test_dir = fs::absolute(values[2]);
            if (first == L"--local-cli") {
                result.local_cli = result.headless = true;
                for (int index = 3; index < count; ++index) result.argv.Append(str(values[index]));
            } else {
                result.local_test = values[3];
                result.start_in_tray = result.local_test == L"tray" || result.local_test == L"tray-measure";
            }
            return result;
        }
        if (first == L"--self-test" || first == L"--simulator" || first == L"--simulator-test") {
            require(count == 4, L"denied", L"测试模式需要输出目录和模拟器端口");
            result.test_dir = fs::absolute(values[2]);
            const auto port = std::wstring_view(values[3]);
            require(!port.empty() && port.size() <= 5 && port.find_first_not_of(L"0123456789") == port.npos,
                    L"denied", L"无效的模拟器端口");
            const auto value = std::stoul(std::wstring(port));
            require(value > 0 && value <= 65535, L"denied", L"无效的模拟器端口");
            result.simulator_port = static_cast<uint16_t>(value);
            result.test_page = first == L"--self-test";
            result.simulator_test = first == L"--simulator-test";
            return result;
        }
    }
    if (count == 2 && first == L"--tray") {
        result.start_in_tray = true;
        return result;
    }
    if (count == 2 && first.starts_with(L"superjlu://")) {
        result.link = first;
        return result;
    }
    result.headless = true;
    for (int index = 1; index < count; ++index) result.argv.Append(str(values[index]));
    return result;
}
}  // namespace
}  // namespace atlas

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    using namespace atlas;
    winrt::init_apartment(winrt::apartment_type::single_threaded);
    bool headless = false;
    std::wstring error;
    try {
        auto opts = options();
        headless = opts.headless;
        return App(std::move(opts)).run(instance);
    } catch (const HostError& problem) {
        error = windows_error(problem);
    } catch (const winrt::hresult_error& problem) {
        error = problem.message();
    } catch (const std::exception&) {
        error = L"Windows 宿主启动失败";
    }
    if (headless) Console::write(STD_ERROR_HANDLE, error + L"\n");
    else MessageBoxW(nullptr, error.c_str(), L"SuperJLU Atlas", MB_ICONERROR | MB_OK);
    return 1;
}
