import CoreFoundation
import Foundation
import JavaScriptCore

struct RuntimeFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

@MainActor
final class CoreRuntime {
    private let context = JSContext()!
    private let host: AppleHost

    init(script: URL, host: AppleHost) throws {
        self.host = host
        bind()
        try evaluate(Self.bootstrap, url: nil)
        try evaluate(BrowserURL.bootstrap, url: nil)
        do {
            try evaluate(String(contentsOf: script, encoding: .utf8), url: script)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            throw RuntimeFailure(message: "Core resource missing at \(script.path). Run the CLI bundled inside SuperJLU.app.")
        }
        var options: [String: Any] = [:]
        #if DEBUG
        if let origin = DebugSchoolSimulator.origin { options["simulatorBase"] = origin.absoluteString }
        #endif
        let argument = String(decoding: try encodedJSON(options), as: UTF8.self)
        try evaluate("""
            const factory = globalThis.SuperJLUCore?.createSuperJLU;
            if (typeof factory !== 'function') throw new Error('core.iife.js must export createSuperJLU');
            globalThis.core = factory(HostBridge, {...\(argument), mcpFiles});
            """, url: nil)
        host.event = { [weak self] event in
            self?.context.objectForKeyedSubscript("__emitHostEvent").call(withArguments: [event])
        }
    }

    @discardableResult
    private func evaluate(_ source: String, url: URL?) throws -> JSValue {
        context.exception = nil
        let result = context.evaluateScript(source, withSourceURL: url)
        if let exception = context.exception { throw RuntimeFailure(message: exception.toString()) }
        guard let result else { throw RuntimeFailure(message: "Could not evaluate JavaScript") }
        return result
    }

    func run(_ body: String, arguments: [String: Any] = [:]) async throws -> JSValue {
        let bindings = try String(decoding: encodedJSON(arguments), as: UTF8.self)
        let names = arguments.keys.sorted().joined(separator: ", ")
        let function = try evaluate("""
            ((resolve, reject) => {
                (async () => {
                    const {\(names)} = JSON.parse(\(jsString(bindings)));
                    \(body)
                })().then(resolve, reject);
            })
            """, url: nil)
        return try await withCheckedThrowingContinuation { continuation in
            let resolve: @convention(block) (JSValue) -> Void = { continuation.resume(returning: $0) }
            let reject: @convention(block) (JSValue) -> Void = { value in
                continuation.resume(throwing: RuntimeFailure(message: value.toString()))
            }
            function.call(withArguments: [resolve, reject])
        }
    }

    private func jsString(_ value: String) -> String {
        // JSON string literal is also a JavaScript string literal in this JSC.
        String(decoding: try! encodedJSON(value), as: UTF8.self)
    }

    private func bind() {
        let invoke: @convention(block) (String, JSValue, JSValue) -> Void = { [weak self] op, args, done in
            guard let self else { return }
            let arguments = args.toArray() ?? []
            Task {
                let reply = await self.host.reply(["id": 0, "op": op, "args": arguments])
                done.call(withArguments: [reply])
            }
        }
        let output: @convention(block) (String, Bool) -> Void = { value, stderr in
            Stdio.write(value, to: stderr ? .standardError : .standardOutput)
        }
        let prompt: @convention(block) (String, Bool, JSValue) -> Void = { question, secret, done in
            Task {
                let answer = await Stdio.prompt(question, secret: secret)
                done.call(withArguments: [answer as Any? ?? null])
            }
        }
        let readFile: @convention(block) (String, Bool, JSValue) -> Void = { path, stdin, done in
            Task {
                do {
                    let data = if stdin && path == "-" {
                        try await Stdio.readToEnd()
                    } else {
                        try await Task.detached { try CliFiles.read(path) }.value
                    }
                    done.call(withArguments: [data.base64EncodedString(), null])
                } catch {
                    done.call(withArguments: [null, (error as? HostFailure)?.message ?? error.localizedDescription])
                }
            }
        }
        let writeFile: @convention(block) (String, String, JSValue) -> Void = { path, text, done in
            Task {
                do {
                    try await Task.detached { try CliFiles.write(path, text: text) }.value
                    done.call(withArguments: [null])
                } catch {
                    done.call(withArguments: [(error as? HostFailure)?.message ?? error.localizedDescription])
                }
            }
        }
        let env: @convention(block) (String) -> String? = { name in
            guard ["JLU_SCHEDULE_CSV", "JLU_GRADES_CSV", "JLU_EXAMS_CSV"].contains(name) else { return nil }
            return ProcessInfo.processInfo.environment[name]
        }
        let encode: @convention(block) (String) -> [UInt8] = { Array($0.utf8) }
        let parseURL: @convention(block) (String, JSValue) -> [String: String]? = { input, base in
            BrowserURL.parse(input, base: base.isNull || base.isUndefined ? nil : base.toString())
        }
        let encodingFor: @convention(block) (String) -> Bool = { label in
            let canonical = ["gbk", "gb2312"].contains(label) ? "gb18030" : label
            return CFStringConvertIANACharSetNameToEncoding(canonical as CFString) != kCFStringEncodingInvalidId
        }
        let decode: @convention(block) ([UInt8], String, Bool) -> String? = { bytes, label, fatal in
            let data = Data(bytes)
            if label == "utf-8" && !fatal { return String(decoding: data, as: UTF8.self) }
            let canonical = ["gbk", "gb2312"].contains(label) ? "gb18030" : label
            let raw = CFStringConvertIANACharSetNameToEncoding(canonical as CFString)
            if raw == kCFStringEncodingInvalidId { return nil }
            let encoding = String.Encoding(rawValue: CFStringConvertEncodingToNSStringEncoding(raw))
            return String(data: data, encoding: encoding)
        }
        let b64: @convention(block) (String, Bool) -> String? = { value, encode in
            if encode {
                return value.data(using: .isoLatin1)?.base64EncodedString()
            }
            let compact = String(value.filter { !" \t\r\n\u{000C}".contains($0) })
            let padding = (4 - compact.utf8.count % 4) % 4
            guard padding != 3, let data = Data(base64Encoded: compact + String(repeating: "=", count: padding)) else {
                return nil
            }
            return String(String.UnicodeScalarView(data.map { UnicodeScalar($0) }))
        }
        let random: @convention(block) (Int) -> [UInt8]? = { count in
            guard (0...65_536).contains(count) else { return nil }
            guard count > 0 else { return [] }
            var bytes = [UInt8](repeating: 0, count: count)
            arc4random_buf(&bytes, count)
            return bytes
        }
        let timer: @convention(block) (Double, JSValue) -> Void = { ms, callback in
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0, min(ms, Double(Int32.max))) / 1000) {
                callback.call(withArguments: [])
            }
        }
        let now: @convention(block) () -> Double = { ProcessInfo.processInfo.systemUptime * 1000 }

        for (name, value) in [
            "__host": invoke, "__output": output, "__prompt": prompt, "__encode": encode, "__decode": decode,
            "__b64": b64, "__random": random, "__timer": timer, "__now": now, "__parseURL": parseURL, "__encodingFor": encodingFor,
            "__readFile": readFile, "__writeFile": writeFile, "__env": env
        ] as [String: Any] { context.setObject(value, forKeyedSubscript: name as NSString) }
    }

    private static let bootstrap = """
    (() => {
        const {__host, __output, __prompt, __encode, __decode, __b64, __random, __timer, __now, __encodingFor,
            __readFile, __writeFile, __env} = globalThis;
        const native = op => (...args) => new Promise((resolve, reject) => __host(op, args, reply => {
            if (reply.ok) resolve(reply.result === null && (
                op.endsWith('.set') || op.endsWith('.delete') || op === 'widget.publish' || op === 'ui.ready'
            ) ? undefined : reply.result);
            else reject(Object.assign(new Error(reply.error.message), {code: reply.error.code}));
        }));
        const group = (name, keys) => Object.fromEntries(keys.map(key => [key, native(name + '.' + key)]));
        const hostEvents = new Set();
        globalThis.__emitHostEvent = event => { for (const listener of hostEvents) listener(event); };
        globalThis.HostBridge = {
            info: native('info'),
            http: group('http', ['request']),
            store: group('store', ['get', 'set', 'delete', 'list', 'getVersioned', 'compareAndSet', 'clearAll']),
            prefs: group('prefs', ['get', 'set']),
            legacy: group('legacy', ['list', 'read']),
            image: group('image', ['decodeGray']),
            open: group('open', ['url']),
            file: group('file', ['save', 'pick']),
            clipboard: group('clipboard', ['write', 'read', 'clear']),
            notify: group('notify', ['permission', 'schedule', 'show']),
            widget: group('widget', ['publish']),
            ui: group('ui', ['setChrome', 'haptic', 'setBadge', 'ready', 'failed']),
            on(listener) { hostEvents.add(listener); return () => hostEvents.delete(listener); },
            back: {handled: native('back.handled')},
        };
        const readFile = (path, stdin) => new Promise((resolve, reject) =>
            __readFile(path, stdin, (data, error) => error === null ? resolve(data) : reject(new Error(error))));
        globalThis.io = {
            out: value => __output(String(value), false),
            err: value => __output(String(value), true),
            prompt: (question, secret = false) => new Promise((resolve, reject) =>
                __prompt(question, secret, answer => answer === null ? reject(new Error('Input closed')) : resolve(answer))),
            readFile: path => readFile(path, true),
            writeFile: (path, text) => new Promise((resolve, reject) =>
                __writeFile(path, text, error => error === null ? resolve() : reject(new Error(error)))),
        };
        globalThis.mcpFiles = {
            getEnv: name => __env(name) ?? undefined,
            readFile: path => readFile(path, false),
        };
        globalThis.TextEncoder ??= class {
            encode(value = '') { return Uint8Array.from(__encode(String(value))); }
        };
        globalThis.TextDecoder ??= class {
            constructor(label = 'utf-8', opts = {}) {
                this.label = String(label).trim().toLowerCase();
                if (!__encodingFor(this.label)) throw new RangeError('Unsupported encoding: ' + this.label);
                this.opts = opts;
            }
            decode(value = new Uint8Array()) {
                const bytes = ArrayBuffer.isView(value)
                    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength) : new Uint8Array(value);
                const result = __decode(Array.from(bytes), this.label, Boolean(this.opts.fatal));
                if (typeof result !== 'string') throw new TypeError('Invalid ' + this.label + ' byte sequence');
                return this.opts.ignoreBOM ? result : result.replace(/^\\uFEFF/, '');
            }
        };
        function base64(value, encode) {
            const result = __b64(String(value), encode);
            if (typeof result !== 'string') throw new TypeError('Invalid base64 input');
            return result;
        }
        globalThis.btoa ??= value => base64(value, true);
        globalThis.atob ??= value => base64(value, false);
        globalThis.crypto ??= {
            getRandomValues(array) {
                const result = __random(array.byteLength);
                if (result == null) throw new RangeError('Random request is too large');
                new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(result);
                return array;
            },
        };
        const timers = new Map();
        let timerID = 0;
        globalThis.setTimeout ??= (callback, ms = 0, ...args) => {
            const id = ++timerID;
            timers.set(id, callback);
            __timer(Number(ms) || 0, () => {
                const fn = timers.get(id);
                if (timers.delete(id)) fn(...args);
            });
            return id;
        };
        globalThis.clearTimeout ??= id => timers.delete(id);
        globalThis.performance ??= {now: __now};
        const log = (...args) => __output(args.map(String).join(' ') + '\\n', true);
        globalThis.console = {log, info: log, debug: log, warn: log, error: log};
    })();
    """
}
