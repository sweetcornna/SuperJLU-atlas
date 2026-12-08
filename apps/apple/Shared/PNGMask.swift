import Foundation
import zlib

// ImageIO on iOS supplies premultiplied pixels. Decode PNG samples for the
// mask before any alpha blending, profile conversion or rounding by Quartz.
enum PNGMask {
    private static let malformed = HostFailure("io", "Invalid PNG pixels")
    private static let adam7 = [(0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
                                (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2)]

    static func decode(_ data: Data, width: Int, height: Int) throws -> Data {
        let bytes = [UInt8](data)
        guard bytes.count >= 33 else { throw malformed }
        let depth = Int(bytes[24])
        let colorType = bytes[25]
        let channels: Int
        switch (colorType, depth) {
        case (0, 1), (0, 2), (0, 4), (0, 8), (0, 16), (3, 1), (3, 2), (3, 4), (3, 8): channels = 1
        case (2, 8), (2, 16): channels = 3
        case (4, 8), (4, 16): channels = 2
        case (6, 8), (6, 16): channels = 4
        default: throw malformed
        }
        guard bytes[26...27].allSatisfy({ $0 == 0 }), bytes[28] <= 1 else { throw malformed }
        var deflated = Data()
        var palette: [UInt8] = []
        var cursor = 33
        while cursor <= bytes.count - 12 {
            let size = bytes[cursor..<(cursor + 4)].reduce(0) { ($0 << 8) | Int($1) }
            guard size <= bytes.count - cursor - 12 else { throw malformed }
            let payload = bytes[(cursor + 8)..<(cursor + 8 + size)]
            switch String(decoding: bytes[(cursor + 4)..<(cursor + 8)], as: UTF8.self) {
            case "IDAT": deflated.append(contentsOf: payload)
            case "PLTE":
                guard size.isMultiple(of: 3) else { throw malformed }
                palette = stride(from: payload.startIndex, to: payload.endIndex, by: 3).map {
                    max(bytes[$0], bytes[$0 + 1], bytes[$0 + 2])
                }
            default: break
            }
            cursor += size + 12
        }

        let bits = depth * channels
        let pixelBytes = max(1, (bits + 7) / 8)
        let passes = (bytes[28] == 0 ? [(0, 0, 1, 1)] : adam7).compactMap { x, y, dx, dy -> Pass? in
            guard x < width, y < height else { return nil }
            let columns = (width - x + dx - 1) / dx
            let rows = (height - y + dy - 1) / dy
            return Pass(x: x, y: y, dx: dx, dy: dy, columns: columns, rows: rows, rowBytes: (columns * bits + 7) / 8)
        }
        var inflatedSize = 0
        for pass in passes {
            let (size, productOverflow) = (pass.rowBytes + 1).multipliedReportingOverflow(by: pass.rows)
            let (sum, sumOverflow) = inflatedSize.addingReportingOverflow(size)
            guard !productOverflow, !sumOverflow else { throw malformed }
            inflatedSize = sum
        }
        var scanlines = [UInt8](repeating: 0, count: inflatedSize)
        var decodedSize = UInt(inflatedSize)
        let result = deflated.withUnsafeBytes { source in
            uncompress(&scanlines, &decodedSize, source.bindMemory(to: UInt8.self).baseAddress, UInt(source.count))
        }
        guard result == Z_OK, decodedSize == scanlines.count else { throw malformed }

        var mask = Data(repeating: 255, count: width * height)
        cursor = 0
        for pass in passes {
            var previous = [UInt8](repeating: 0, count: pass.rowBytes)
            var row = previous
            for y in 0..<pass.rows {
                let filter = scanlines[cursor]
                guard filter <= 4 else { throw malformed }
                cursor += 1
                for i in row.indices {
                    let left = i >= pixelBytes ? row[i - pixelBytes] : 0
                    let upperLeft = i >= pixelBytes ? previous[i - pixelBytes] : 0
                    row[i] = scanlines[cursor + i] &+ predictor(filter, left, previous[i], upperLeft)
                }
                cursor += pass.rowBytes
                for x in 0..<pass.columns {
                    let bit = x * bits
                    let offset = bit / 8
                    let sample = depth < 8 ? (row[offset] >> (8 - depth - bit % 8)) & UInt8((1 << depth) - 1) : row[offset]
                    let brightest: UInt8
                    switch colorType {
                    case 3:
                        guard Int(sample) < palette.count else { throw malformed }
                        brightest = palette[Int(sample)]
                    case 2, 6:
                        let step = depth / 8
                        brightest = max(sample, row[offset + step], row[offset + 2 * step])
                    default:
                        brightest = depth < 8 ? UInt8(Int(sample) * 255 / ((1 << depth) - 1)) : sample
                    }
                    if brightest < 50 { mask[(pass.y + y * pass.dy) * width + pass.x + x * pass.dx] = 0 }
                }
                swap(&row, &previous)
            }
        }
        return mask
    }

    private struct Pass {
        let x: Int, y: Int, dx: Int, dy: Int, columns: Int, rows: Int, rowBytes: Int
    }

    private static func predictor(_ filter: UInt8, _ left: UInt8, _ above: UInt8, _ upperLeft: UInt8) -> UInt8 {
        switch filter {
        case 0: return 0
        case 1: return left
        case 2: return above
        case 3: return UInt8((Int(left) + Int(above)) / 2)
        default:
            let a = Int(left), b = Int(above), c = Int(upperLeft)
            let p = a + b - c
            let da = abs(p - a), db = abs(p - b), dc = abs(p - c)
            if da <= db && da <= dc { return left }
            return db <= dc ? above : upperLeft
        }
    }
}
