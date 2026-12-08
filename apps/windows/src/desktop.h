#pragma once
#include "tray-state.h"

#include <cstdint>
#include <deque>

namespace atlas {
constexpr UINT tray_message = WM_APP + 1;
constexpr UINT_PTR notification_timer = 1;
constexpr UINT_PTR clipboard_timer = 2;
constexpr UINT_PTR tray_timer = 3;
constexpr UINT_PTR tray_refresh_timer = 4;
constexpr UINT tray_only_command = 4;
constexpr UINT startup_command = 5;
bool packaged_app();

bool system_dark();
JsonObject app_info(bool headless, bool debug);
void open_url(std::wstring_view url);
JsonObject decode_gray(std::wstring_view encoded, bool rgb_mask);
IJsonValue save_file(HWND owner, const JsonObject& spec);
IJsonValue pick_file(HWND owner, const JsonObject& options);
std::wstring clipboard_read(HWND owner);
DWORD clipboard_write(HWND owner, std::wstring_view text, bool sensitive);
bool clipboard_clear(HWND owner, std::optional<DWORD> unchanged = {});
void set_badge(HWND owner, int count);

class Tray {
public:
    Tray(HWND window, bool packaged);
    ~Tray();
    void add();
    void reset();
    void clear_snapshot();
    static void validate_snapshot(const JsonObject& snapshot);
    void publish(const JsonObject& snapshot);
    void refresh();
    UINT menu();
    bool measure(MEASUREITEMSTRUCT& item) const;
    bool draw(const DRAWITEMSTRUCT& item) const;
    void toggle_startup();
    bool notification_allowed() const;
    using RememberToast = std::function<void(std::wstring_view, std::wstring_view)>;
    void show(const JsonObject& item, const RememberToast& remember);
    bool try_show(const JsonObject& item, const RememberToast& remember);
    void advance_balloons();
    void retain_balloon(const ReminderPlan::ActiveReminders& active);
    std::wstring balloon_event(UINT message);
    bool packaged() const { return packaged_; }
    static void revoke_toast(std::wstring_view tag);
    bool available() const { return added_; }
#if ATLAS_DEBUG_BRIDGE
    bool balloon_pending_for_test() const { return balloon_.busy(); }
#endif

private:
    void dismiss_balloon();
    void tip(std::wstring_view next) const;
    HWND window_;
    bool packaged_;
    bool has_snapshot_ = false;
    std::wstring covered_through_;
    HFONT menu_font_ = nullptr;
    bool added_ = false;
    JsonArray sessions_;
    BalloonSlot balloon_;
    std::deque<JsonObject> balloons_;
};
}  // namespace atlas
