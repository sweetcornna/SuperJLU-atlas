#pragma once
#include "common.h"

#include <cstdint>

namespace atlas {
constexpr UINT tray_message = WM_APP + 1;
constexpr UINT_PTR notification_timer = 1;
constexpr UINT_PTR clipboard_timer = 2;
constexpr UINT_PTR tray_timer = 3;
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
void clipboard_clear(HWND owner, std::optional<DWORD> unchanged = {});
void set_badge(HWND owner, int count);
uint64_t utc_now();
uint64_t notification_time(std::wstring_view value);
std::wstring shanghai_now();

class Tray {
public:
    Tray(HWND window, bool packaged);
    ~Tray();
    void add();
    void publish(const JsonObject& snapshot);
    void refresh();
    UINT menu();
    bool measure(MEASUREITEMSTRUCT& item) const;
    bool draw(const DRAWITEMSTRUCT& item) const;
    void toggle_startup();
    bool notification_allowed() const;
    void show(const JsonObject& item);
    std::wstring take_link();
    bool available() const { return added_; }

private:
    void tip(std::wstring_view next) const;
    HWND window_;
    bool packaged_;
    bool has_schedule_ = false;
    HFONT menu_font_ = nullptr;
    bool added_ = false;
    JsonArray sessions_;
    std::wstring deep_link_;
};
}  // namespace atlas
