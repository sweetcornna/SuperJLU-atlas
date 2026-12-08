import Foundation

enum BrowserURL {
    // JavaScriptCore is an ECMAScript engine and does not ship DOM URL globals.
    static func parse(_ input: String, base: String?) -> [String: String]? {
        let input = input.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\t", with: "")
            .replacingOccurrences(of: "\n", with: "")
            .replacingOccurrences(of: "\r", with: "")
        let baseURL = base.flatMap { URL(string: $0) }
        guard let url = URL(string: input, relativeTo: baseURL)?.absoluteURL,
              var parts = URLComponents(url: url.standardized, resolvingAgainstBaseURL: true),
              let scheme = parts.scheme?.lowercased() else { return nil }
        parts.scheme = scheme
        let hostname = url.host?.lowercased() ?? ""
        let defaultPort = ["http": 80, "https": 443, "ws": 80, "wss": 443, "ftp": 21]
        if let implicit = defaultPort[scheme] {
            guard !hostname.isEmpty, parts.port.map({ (0...65535).contains($0) }) ?? true else { return nil }
            parts.host = hostname
            if parts.port == implicit { parts.port = nil }
            if parts.percentEncodedPath.isEmpty { parts.percentEncodedPath = "/" }
        }
        guard let href = parts.string else { return nil }
        let port = parts.port.map(String.init) ?? ""
        let host = hostname + (port.isEmpty ? "" : ":" + port)
        return [
            "href": href, "origin": defaultPort[scheme] == nil ? "null" : "\(scheme)://\(host)",
            "protocol": scheme + ":", "host": host, "hostname": hostname, "port": port,
            "username": parts.percentEncodedUser ?? "", "password": parts.percentEncodedPassword ?? "",
            "pathname": parts.percentEncodedPath,
            "search": suffix("?", parts.percentEncodedQuery), "hash": suffix("#", parts.percentEncodedFragment),
        ]
    }

    private static func suffix(_ prefix: String, _ value: String?) -> String {
        guard let value, !value.isEmpty else { return "" }
        return prefix + value
    }

    static let bootstrap = """
    ((parse) => {
        
        const formEncode = value => encodeURIComponent(String(value))
            .replace(/[!'()~]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
        function formDecode(value) {
            const bytes = [];
            for (let i = 0; i < value.length;) {
                const escape = value[i] === '%' && /^[0-9a-f]{2}$/i.test(value.slice(i + 1, i + 3));
                if (escape) { bytes.push(parseInt(value.slice(i + 1, i + 3), 16)); i += 3; continue; }
                const char = String.fromCodePoint(value.codePointAt(i));
                bytes.push(...new TextEncoder().encode(char === '+' ? ' ' : char));
                i += char.length;
            }
            return new TextDecoder('utf-8', {ignoreBOM: true}).decode(Uint8Array.from(bytes));
        }

        globalThis.URLSearchParams ??= class URLSearchParams {
            #items = [];
            #changed;
            constructor(initial = '', changed) {
                this.#changed = changed;
                if (typeof initial === 'string') {
                    this.#items = initial.replace(/^\\?/, '').split('&').filter(Boolean).map(field => {
                        const i = field.indexOf('=');
                        return i < 0 ? [formDecode(field), ''] : [formDecode(field.slice(0, i)), formDecode(field.slice(i + 1))];
                    });
                } else {
                    const entries = initial[Symbol.iterator] ? initial : Object.entries(initial);
                    for (const entry of entries) {
                        if (entry.length !== 2) throw new TypeError('URLSearchParams pair expected');
                        this.#items.push([String(entry[0]), String(entry[1])]);
                    }
                }
            }
            get size() { return this.#items.length; }
            append(name, value) { this.#items.push([String(name), String(value)]); this.#changed?.(this); }
            delete(name, value) {
                name = String(name);
                this.#items = this.#items.filter(([k, v]) => k !== name || (value !== undefined && v !== String(value)));
                this.#changed?.(this);
            }
            get(name) { return this.#items.find(([k]) => k === String(name))?.[1] ?? null; }
            getAll(name) { return this.#items.filter(([k]) => k === String(name)).map(([, v]) => v); }
            has(name, value) {
                return this.#items.some(([k, v]) => k === String(name) && (value === undefined || v === String(value)));
            }
            set(name, value) {
                name = String(name); value = String(value);
                const index = this.#items.findIndex(([k]) => k === name);
                if (index < 0) this.#items.push([name, value]);
                else this.#items = this.#items.filter(([k], i) => k !== name || i === index).map(([k, v]) => [k, k === name ? value : v]);
                this.#changed?.(this);
            }
            sort() { this.#items.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0); this.#changed?.(this); }
            *entries() { for (const entry of this.#items) yield [...entry]; }
            *keys() { for (const [key] of this.#items) yield key; }
            *values() { for (const [, value] of this.#items) yield value; }
            [Symbol.iterator]() { return this.entries(); }
            forEach(fn, thisArg) { for (const [key, value] of this.#items) fn.call(thisArg, value, key, this); }
            toString() { return this.#items.map(pair => pair.map(formEncode).join('=')).join('&'); }
        };

        if (globalThis.URL) return;
        class NativeURL {
            #spec;
            #params;
            constructor(input, base) { this.#update(String(input), base == null ? null : String(base)); }
            #update(input, base = null) {
                const spec = parse(input, base);
                if (spec == null) throw new TypeError('Invalid URL');
                this.#spec = spec;
                this.#params = new URLSearchParams(spec.search, params => {
                    const query = params.toString();
                    this.#spec = parse(this.#root + (query ? '?' + query : '') + this.#spec.hash, null);
                });
            }
            get #root() {
                const href = this.#spec.href;
                const delimiter = href.search(/[?#]/);
                return delimiter < 0 ? href : href.slice(0, delimiter);
            }
            get origin() { return this.#spec.origin; }
            get protocol() { return this.#spec.protocol; }
            get host() { return this.#spec.host; }
            get hostname() { return this.#spec.hostname; }
            get port() { return this.#spec.port; }
            get username() { return this.#spec.username; }
            get password() { return this.#spec.password; }
            get pathname() { return this.#spec.pathname; }
            get searchParams() { return this.#params; }
            get href() { return this.#spec.href; }
            set href(value) { this.#update(String(value)); }
            get search() { return this.#spec.search; }
            set search(value) {
                value = String(value);
                const suffix = value ? '?' + value.replace(/^\\?/, '').replace(/#/g, '%23') : '';
                this.#update(this.#root + suffix + this.#spec.hash);
            }
            get hash() { return this.#spec.hash; }
            set hash(value) {
                value = String(value);
                this.#update(this.#root + this.#spec.search + (value ? '#' + value.replace(/^#/, '') : ''));
            }
            toJSON() { return this.href; }
            toString() { return this.href; }
            static canParse(input, base) { try { new NativeURL(input, base); return true; } catch { return false; } }
            static parse(input, base) { try { return new NativeURL(input, base); } catch { return null; } }
        }
        globalThis.URL = NativeURL;
    })(globalThis.__parseURL);
    """
}
