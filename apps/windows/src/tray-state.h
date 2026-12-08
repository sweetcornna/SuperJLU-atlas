#pragma once
#include "storage.h"

#include <winrt/Windows.UI.Notifications.h>
#include <functional>
#include <set>

namespace atlas {
uint64_t utc_now();
uint64_t notification_time(std::wstring_view value);
std::optional<uint64_t> notification_expiry(const JsonObject& item);
winrt::Windows::Foundation::DateTime toast_time(uint64_t ticks);
winrt::Windows::UI::Notifications::ScheduledToastNotification make_scheduled_toast(
    const winrt::Windows::Data::Xml::Dom::XmlDocument& xml, uint64_t due, std::optional<uint64_t> expiry,
    const winrt::hstring& id);
std::wstring shanghai_now();
uint64_t tray_refresh_time(const JsonObject& snapshot);
bool tray_needs_update(std::wstring_view through, std::wstring_view shanghai_now, bool has_course = false);
bool restore_tray_record(Storage& cache, std::wstring_view name,
                         const std::function<void(const IJsonValue&)>& restore);
bool portable_startup_enabled(std::wstring_view command, HKEY root = HKEY_CURRENT_USER);
void toggle_portable_startup(std::wstring_view command, HKEY root = HKEY_CURRENT_USER);

class ReminderPlan {
public:
    using ActiveReminders = std::set<std::wstring>;
    explicit ReminderPlan(Storage& cache) : cache_(cache) {}
    void restore(const IJsonValue& saved);
    void reset(uint64_t generation);
    void replace(const JsonArray& values, std::optional<uint64_t> basis = {}, uint64_t now = utc_now());
    bool reconcile(const std::function<void(const ActiveReminders&)>& apply);
    void deliver(uint64_t now, const std::function<bool(const JsonObject&)>& send,
                 const std::function<void()>& rearm = {}, uint64_t lead = 0);
    uint64_t next(uint64_t now, uint64_t lead = 0) const;

private:
    struct Entry {
        uint64_t due;
        std::optional<uint64_t> expires_at;
        std::wstring id;
        JsonObject item;
    };

    static std::vector<Entry> parse_plan(const JsonArray& values, const std::set<std::wstring>& delivered);
    bool load(const IJsonValue& saved);
    IJsonValue payload(const std::vector<Entry>& pending) const;
    Storage& cache_;
    uint64_t generation_ = 0;
    std::vector<Entry> pending_;
    std::set<std::wstring> delivered_;
    ActiveReminders active_;
    IJsonValue basis_ = nil();
    uint64_t retry_at_ = 0;
};

class BalloonSlot {
public:
    bool busy() const { return link_.has_value(); }
    bool submitted(std::wstring link, std::wstring_view reminder = {}) {
        if (busy()) return false;
        link_ = std::move(link);
        reminder_ = reminder;
        return true;
    }
    const std::wstring& reminder() const { return reminder_; }
    void shown() { visible_ = busy(); }
    void closed() { link_.reset(); reminder_.clear(); visible_ = false; }
    std::wstring clicked() {
        auto link = visible_ ? std::move(*link_) : std::wstring{};
        closed();
        return link;
    }

private:
    std::optional<std::wstring> link_;
    std::wstring reminder_;
    bool visible_ = false;
};
}  // namespace atlas
