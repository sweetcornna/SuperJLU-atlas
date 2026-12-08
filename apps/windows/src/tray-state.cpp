#include "tray-state.h"

#include <winrt/Windows.Data.Xml.Dom.h>
#include <algorithm>

namespace atlas {
namespace {
uint64_t as_ticks(const FILETIME& time) {
    return (uint64_t(time.dwHighDateTime) << 32) | time.dwLowDateTime;
}

uint64_t as_ticks(const SYSTEMTIME& time) {
    FILETIME file{};
    check_win(SystemTimeToFileTime(&time, &file), L"denied", L"日期时间无效");
    return as_ticks(file);
}

constexpr int64_t minute = 60LL * 10'000'000;

int digits(std::wstring_view s, size_t start, size_t count) {
    int value = 0;
    for (const auto c : s.substr(start, count)) {
        require(c >= L'0' && c <= L'9', L"denied", L"日期时间无效");
        value = 10 * value + c - L'0';
    }
    return value;
}

constexpr uint64_t day = 24 * 60 * minute;
constexpr uint64_t minute_ticks = minute;
constexpr uint64_t retry_interval = minute_ticks / 2;
constexpr auto startup_key = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr auto startup_value = L"SuperJLU Atlas";
}  // namespace

uint64_t utc_now() {
    FILETIME now{};
    GetSystemTimePreciseAsFileTime(&now);
    return as_ticks(now);
}

uint64_t notification_time(std::wstring_view value) {
    require(value.size() >= 16 && value[4] == L'-' && value[7] == L'-' &&
            (value[10] == L'T' || value[10] == L' ') && value[13] == L':', L"denied", L"日期时间无效");
    SYSTEMTIME time{};
    time.wYear = static_cast<WORD>(digits(value, 0, 4));
    time.wMonth = static_cast<WORD>(digits(value, 5, 2));
    time.wDay = static_cast<WORD>(digits(value, 8, 2));
    time.wHour = static_cast<WORD>(digits(value, 11, 2));
    time.wMinute = static_cast<WORD>(digits(value, 14, 2));
    size_t end = 16;
    if (value.size() >= 19 && value[16] == L':') {
        time.wSecond = static_cast<WORD>(digits(value, 17, 2));
        end = 19;
    }
    if (end < value.size() && value[end] == L'.') {
        const auto start = ++end;
        while (end < value.size() && value[end] >= L'0' && value[end] <= L'9') ++end;
        require(end > start, L"denied", L"日期时间无效");
        const auto length = std::min<size_t>(3, end - start);
        const auto fraction = digits(value, start, length);
        time.wMilliseconds = static_cast<WORD>(fraction * (length == 3 ? 1 : length == 2 ? 10 : 100));
    }
    const auto suffix = value.substr(end);
    // The shared core emits local Shanghai times without a suffix.
    if (suffix.empty()) return as_ticks(time) - 480 * minute;
    if (suffix == L"Z") return as_ticks(time);
    require(suffix.size() == 6 && (suffix[0] == L'+' || suffix[0] == L'-') && suffix[3] == L':',
            L"denied", L"日期时区无效");
    const auto hours = digits(suffix, 1, 2);
    const auto minutes = digits(suffix, 4, 2);
    require(hours < 24 && minutes < 60, L"denied", L"日期时区无效");
    const auto offset = ((hours * 60) + minutes) * minute;
    return as_ticks(time) + (suffix[0] == L'+' ? -offset : offset);
}

std::optional<uint64_t> notification_expiry(const JsonObject& item) {
    if (!item.HasKey(L"expiresAt")) return std::nullopt;
    return notification_time(item.GetNamedString(L"expiresAt"));
}

winrt::Windows::Foundation::DateTime toast_time(uint64_t ticks) {
    return winrt::clock::time_point{winrt::clock::duration{static_cast<int64_t>(ticks)}};
}

winrt::Windows::UI::Notifications::ScheduledToastNotification make_scheduled_toast(
    const winrt::Windows::Data::Xml::Dom::XmlDocument& xml, uint64_t due, std::optional<uint64_t> expiry,
    const winrt::hstring& id) {
    winrt::Windows::UI::Notifications::ScheduledToastNotification toast(xml, toast_time(due));
    toast.Tag(id);
    if (expiry) toast.ExpirationTime(toast_time(*expiry));
    return toast;
}

std::wstring shanghai_now() {
    const uint64_t wall = utc_now() + 480 * minute;
    const FILETIME file{static_cast<DWORD>(wall), static_cast<DWORD>(wall >> 32)};
    SYSTEMTIME time{};
    FileTimeToSystemTime(&file, &time);
    wchar_t iso[24]{};
    swprintf_s(iso, L"%04u-%02u-%02uT%02u:%02u:%02u", time.wYear, time.wMonth, time.wDay,
               time.wHour, time.wMinute, time.wSecond);
    return iso;
}

uint64_t tray_refresh_time(const JsonObject& snapshot) {
    const auto generated = std::wstring(snapshot.GetNamedString(L"generatedAt"));
    const auto generated_at = notification_time(generated);
    const auto shanghai_day = (generated_at + 480 * minute_ticks) / day;
    const auto through = snapshot.GetNamedValue(L"coveredThrough", nil());
    const auto coverage = through.ValueType() == JsonValueType::Null ?
        (shanghai_day + 14) * day - 480 * minute_ticks :
        notification_time(std::wstring(through.GetString()) + L"T00:00") + day;
    const auto boundary = snapshot.GetNamedValue(L"termBoundary", nil());
    if (boundary.ValueType() != JsonValueType::Null) {
        const auto midnight = notification_time(std::wstring(boundary.GetString()) + L"T00:00");
        if (midnight > generated_at) return coverage > generated_at ? std::min(coverage, midnight) : midnight;
    }
    return coverage > generated_at ? coverage : 0;
}

bool tray_needs_update(std::wstring_view through, std::wstring_view shanghai_now, bool has_course) {
    return !has_course && (through.empty() || shanghai_now.substr(0, 10) > through);
}

bool portable_startup_enabled(std::wstring_view command, HKEY root) {
    DWORD size = 0;
    if (RegGetValueW(root, startup_key, startup_value, RRF_RT_REG_SZ,
                     nullptr, nullptr, &size) != ERROR_SUCCESS) return false;
    std::wstring registered(size / sizeof(wchar_t), L'\0');
    return RegGetValueW(root, startup_key, startup_value, RRF_RT_REG_SZ,
                        nullptr, registered.data(), &size) == ERROR_SUCCESS &&
           CompareStringOrdinal(registered.c_str(), -1, command.data(), static_cast<int>(command.size()),
                                TRUE) == CSTR_EQUAL;
}

void toggle_portable_startup(std::wstring_view command, HKEY root) {
    HKEY key{};
    const auto status = RegOpenKeyExW(root, startup_key, 0, KEY_SET_VALUE, &key);
    winrt::check_hresult(HRESULT_FROM_WIN32(status));
    const std::unique_ptr<std::remove_pointer_t<HKEY>, decltype(&RegCloseKey)> close(key, RegCloseKey);
    if (portable_startup_enabled(command, root)) {
        winrt::check_hresult(HRESULT_FROM_WIN32(RegDeleteValueW(key, startup_value)));
        return;
    }
    const std::wstring value(command);
    winrt::check_hresult(HRESULT_FROM_WIN32(RegSetValueExW(key, startup_value, 0, REG_SZ,
        reinterpret_cast<const BYTE*>(value.c_str()), static_cast<DWORD>((value.size() + 1) * sizeof(wchar_t)))));
}

bool restore_tray_record(Storage& cache, std::wstring_view name,
                         const std::function<void(const IJsonValue&)>& restore) {
    try {
        const auto value = cache.get_cache(name);
        if (value.ValueType() == JsonValueType::Null) return false;
        restore(value);
        return true;
    } catch (const HostError& error) {
        OutputDebugStringW(error.message.c_str());
    } catch (const winrt::hresult_error& error) {
        OutputDebugStringW(error.message().c_str());
    }
    return false;
}

std::vector<ReminderPlan::Entry> ReminderPlan::parse_plan(const JsonArray& values,
                                                          const std::set<std::wstring>& delivered) {
    std::vector<Entry> result;
    auto ids = delivered;
    for (const auto& value : values) {
        const auto item = value.GetObject();
        auto id = std::wstring(item.GetNamedString(L"id"));
        item.GetNamedString(L"title");
        item.GetNamedString(L"body");
        const auto due = notification_time(item.GetNamedString(L"at"));
        const auto expires_at = notification_expiry(item);
        if (ids.insert(id).second) result.push_back({due, expires_at, std::move(id), item});
    }
    std::ranges::stable_sort(result, {}, &Entry::due);
    return result;
}

void ReminderPlan::restore(const IJsonValue& saved) {
    basis_ = nil();
    active_.clear();
    if (saved.ValueType() == JsonValueType::Array) {
        delivered_.clear();
        pending_ = parse_plan(saved.GetArray(), delivered_);
        return;
    }
    const auto data = saved.GetObject();
    std::set<std::wstring> delivered;
    for (const auto& id : data.GetNamedArray(L"delivered")) delivered.emplace(id.GetString());
    pending_ = parse_plan(data.GetNamedArray(L"pending"), delivered);
    delivered_ = std::move(delivered);
    if (data.HasKey(L"active")) {
        for (const auto& id : data.GetNamedArray(L"active")) active_.emplace(id.GetString());
    }
    basis_ = data.GetNamedValue(L"basis", nil());
}

bool ReminderPlan::load(const IJsonValue& saved) {
    try {
        if (saved.ValueType() != JsonValueType::Null) {
            restore(saved);
            return true;
        }
    } catch (const HostError& error) {
        OutputDebugStringW(error.message.c_str());
    } catch (const winrt::hresult_error& error) {
        OutputDebugStringW(error.message().c_str());
    }
    reset(generation_);
    return false;
}

void ReminderPlan::reset(uint64_t generation) {
    pending_.clear();
    delivered_.clear();
    active_.clear();
    basis_ = nil();
    retry_at_ = 0;
    generation_ = generation;
}

IJsonValue ReminderPlan::payload(const std::vector<Entry>& pending) const {
    JsonArray values, ids, active;
    for (const auto& entry : pending) values.Append(entry.item);
    for (const auto& id : delivered_) ids.Append(str(id));
    for (const auto& id : active_) active.Append(str(id));
    auto value = object({{L"pending", values}, {L"delivered", ids}, {L"active", active}});
    if (basis_.ValueType() != JsonValueType::Null) value.Insert(L"basis", basis_);
    return value;
}

void ReminderPlan::replace(const JsonArray& values, std::optional<uint64_t> basis, uint64_t now) {
    const auto saved = cache_.use_cache(L"reminders", generation_, [&](const auto& current, const auto& save) {
        load(current);
        auto plan = parse_plan(values, {});
        std::set<std::wstring_view> waiting;
        for (const auto& entry : pending_) waiting.insert(entry.id);
        ActiveReminders active;
        std::erase_if(plan, [&](const auto& entry) {
            if (entry.expires_at && *entry.expires_at <= std::max(now, entry.due)) return true;
            if (active_.contains(entry.id)) active.insert(entry.id);
            return delivered_.contains(entry.id) || (entry.due <= now && !waiting.contains(entry.id));
        });
        active_ = std::move(active);
        basis_ = nil();
        save(payload(plan));
        pending_ = std::move(plan);
        retry_at_ = 0;
    }, basis);
    require(saved, basis ? L"conflict" : L"io", L"本地存储已重置，旧托盘提醒未保存");
}

bool ReminderPlan::reconcile(const std::function<void(const ActiveReminders&)>& apply) {
    bool present = false;
    cache_.use_cache(L"reminders", generation_, [&](const auto& saved, const auto&) {
        present = load(saved);
        apply(active_);
    });
    return present;
}

void ReminderPlan::deliver(uint64_t now, const std::function<bool(const JsonObject&)>& send,
                           const std::function<void()>& rearm, uint64_t lead) {
    cache_.use_cache(L"reminders", generation_, [&](const auto& saved, const auto& save) {
        load(saved);
        retry_at_ = 0;
        while (!pending_.empty() && pending_.front().due <= now + lead) {
            const auto& entry = pending_.front();
            if (!entry.expires_at || std::max(now, entry.due) < *entry.expires_at) {
                if (!send(entry.item)) {
                    retry_at_ = now + retry_interval;
                    if (entry.expires_at) retry_at_ = std::min(retry_at_, *entry.expires_at);
                    break;
                }
                delivered_.insert(entry.id);
                active_.insert(entry.id);
            }
            pending_.erase(pending_.begin());
            save(payload(pending_));
        }
        if (rearm) rearm();
    });
}

uint64_t ReminderPlan::next(uint64_t now, uint64_t lead) const {
    if (pending_.empty()) return 0;
    const auto due = pending_.front().due - lead;
    return due <= now && retry_at_ > now ? retry_at_ : due;
}
}  // namespace atlas
