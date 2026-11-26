# FileFlex Optimizer

A privacy-first, 100% client-side file optimization, format conversion, and lossless size-targeting web application. Every operation runs locally in the user's browser — no files are uploaded to any external server.

---

## Key Features

- **Three Optimization Modes**:
  - **Make smaller (`shrink`)**: Compresses images, PDFs, DOCX/PPTX archives, and media files toward a target file size.
  - **Boost quality (`boost`)**: Upscales and enhances images (with format-safe container padding to hit target sizes) and pads documents/media cleanly.
  - **Boost size only (`size-only`)**: Increases any file's size to an exact **KB, MB, GB, or TB** target with **0% quality change** (original bytes preserved bit-for-bit). Supports zero-copy `Blob` composition up to **2 GB** and direct-to-disk streaming via the File System Access API (`showSaveFilePicker`) for multi-GB and **TB** targets.
- **Flexible Target Size Controls**:
  - Selectable units: **KB**, **MB**, **GB**, **TB**.
  - Synchronized range slider (`1–1024`) and manual numeric input with real-time validation, byte-count summary, and browser memory advisories.
- **Multi-Format Image Processing**:
  - Supports **JPG/JPEG, PNG, WebP, GIF (including animated GIFs), BMP, TIFF, AVIF, and HEIC/HEIF**.
  - Preserves alpha transparency for formats that support it (`PNG`, `WebP`, `GIF`, `BMP`, `TIFF`, `AVIF`) and flattens onto white when converting to `JPEG`.
  - Allows preserving the original format (`Auto`) or converting between supported image formats.
- **PDF → Editable Word (`.docx`) Converter**:
  - Extracts real editable text (paragraphs, headings, bold/italic styles, font sizes, page breaks) and embedded raster images (`word/media/image*.png`) into a standard OOXML `.docx` package.
- **Live Side-by-Side Preview & Summary**:
  - Compares original vs. processed files (including in-browser PNG previews for TIFF and HEIC files), displays per-file status badges, aggregate size savings/changes, and toast notifications.
- **Light & Dark Theme**:
  - Persistent theme toggle stored in `localStorage`, responsive across desktop, tablet, and mobile viewports, with keyboard-accessible drag-and-drop and clipboard paste support.

---

## Supported Formats

| Category | Formats | Shrink Behavior | Boost Behavior | Size-Only (Lossless) |
| :--- | :--- | :--- | :--- | :--- |
| **Images (Lossy)** | JPG/JPEG, WebP, AVIF | Binary-search quality (`0.08–0.95`) + adaptive resolution scaling | Resolution upscale + format-safe padding (`RIFF JUNK`, ISOBMFF `free`, trailing bytes) | Exact bit-for-bit original + safe container padding |
| **Images (Lossless)** | PNG, BMP, TIFF | Palette quantization (PNG) + adaptive resolution scaling | Resolution upscale + `PNG tEXt` CRC32 chunk / `BMP bfSize` update / TIFF padding | Exact bit-for-bit original + safe padding |
| **Images (Animated)** | GIF | Multi-frame decode (`omggif`), palette bit reduction + scaling, re-encode preserving delays & disposal | Upscale + valid GIF Comment Extension blocks before `0x3B` trailer | Exact bit-for-bit original + safe padding |
| **Images (Apple)** | HEIC / HEIF | Decoded via `heic2any` → converted to JPEG (or user-selected format) | Decoded → upscaled & padded in target format | Exact bit-for-bit original + padding |
| **Documents** | PDF | `pdf-lib` object-stream compaction + `PDF.js` page re-compression fallback; or **PDF → `.docx`** conversion | Valid PDF `%` comment lines appended cleanly | Exact bit-for-bit original + valid `%` comment padding (KB–TB) |
| **Office Archives** | DOCX, PPTX | `JSZip` media image re-compression + DEFLATE level 9 re-packing | Valid XML comment padding inside `docProps/app.xml` / `[Content_Types].xml` | Exact bit-for-bit original + padding |
| **Audio & Video** | MP3, WAV, OGG, M4A, MP4, WebM, MOV | `CompressionStream('gzip')` when smaller; retains original if already compressed (never slices/corrupts) | ISOBMFF `free` box (MP4/M4A/MOV) or trailing padding | Exact bit-for-bit original + 32/64-bit `free` box or padding |

---

## System Architecture

FileFlex Optimizer is built as a **zero-build, static client-side Single-Page Application (SPA)** using vanilla HTML5, CSS3, and ES6+ JavaScript, paired with locally vendored Web codecs.

```mermaid
flowchart TD
    UI["UI Layer (index.html + styles.css)"] --> State["State & Validation Controller (script.js)"]
    State --> Router{"File Type & Mode Router"}

    Router -->|"PDF + to-docx"| PdfDocx["PDF -> Editable DOCX Engine\n(PDF.js + JSZip OOXML Builder)"]
    Router -->|"mode === size-only"| Lossless["Lossless Size Boost Engine"]
    Router -->|"Image Format"| ImgEngine["Multi-Format Image Codec Engine\n(Canvas + omggif + UTIF + heic2any)"]
    Router -->|"PDF (optimize)"| PdfOpt["PDF Optimizer\n(pdf-lib + PDF.js)"]
    Router -->|"DOCX / PPTX"| OoxmlOpt["OOXML Optimizer\n(JSZip + Canvas Media)"]
    Router -->|"Audio / Video"| MediaOpt["Media Optimizer\n(CompressionStream / ISOBMFF)"]

    Lossless -->|"<= 2 GB"| ZeroCopy["Zero-Copy Blob Composer\n(Single 4 MB Reusable Chunk)"]
    Lossless -->|"> 2 GB (GB / TB)"| DiskStream["Direct-to-Disk Streamer\n(showSaveFilePicker API)"]

    PdfDocx --> Output["Preview & Download Manager"]
    ImgEngine --> Output
    PdfOpt --> Output
    OoxmlOpt --> Output
    MediaOpt --> Output
    ZeroCopy --> Output
    DiskStream --> Output
```

### Architectural Highlights

1. **Zero-Copy & Streaming GB/TB Architecture (`buildZeroCopyBlob` / `streamEntryToDisk`)**:
   - Allocating a single `Uint8Array` for 1 GB+ crashes browser tabs.
   - For targets **≤ 2 GB**, `buildZeroCopyBlob()` allocates **one 4 MB `Uint8Array`** and pushes repeated references to it into a `Blob` parts array, creating a 1 GB–2 GB downloadable `Blob` using ~4 MB of JavaScript heap.
   - For targets **> 2 GB (multi-GB to TB)**, `streamEntryToDisk()` uses the browser's **File System Access API (`window.showSaveFilePicker`)** to write the original file followed by reusable 4 MB chunks directly to disk with live progress reporting.

2. **PDF → Editable Word (`.docx`) Pipeline (`convertPdfToDocx`)**:
   - **Text Reconstruction**: Uses `PDF.js` `page.getTextContent()` to extract text items with `(x, y)` coordinates, font sizes, and font family metadata. Items are sorted top-to-bottom / left-to-right, grouped into lines and paragraphs, and mapped to Word `Heading1`, `Heading2`, or `Normal` runs (`<w:b/>`, `<w:i/>`, `<w:sz>`).
   - **Image Extraction**: Walks `page.getOperatorList()` for `paintImageXObject`, `paintJpegXObject`, and `paintInlineImageXObject`, converts raw pixel buffers to PNGs in `word/media/`, and embeds `<w:drawing>` elements sized in EMUs to fit page margins.
   - **OOXML Packaging**: Generates `[Content_Types].xml`, `_rels/.rels`, `word/_rels/document.xml.rels`, `word/styles.xml`, and `word/document.xml` via `JSZip`.

3. **Format-Safe Container Padding**:
   - **PNG**: Inserts a valid `tEXt` chunk with computed **CRC32** directly before `IEND`.
   - **WebP**: Appends a RIFF `JUNK` chunk and updates the RIFF header size at bytes `4–7`.
   - **GIF**: Inserts valid Comment Extension blocks (`0x21 0xFE`) before the `0x3B` trailer.
   - **AVIF / MP4 / M4A / MOV**: Appends a 32-bit or 64-bit `largesize` ISOBMFF `free` box.
   - **BMP**: Updates `BITMAPFILEHEADER.bfSize` after appending padding.

---

## Project Structure

```text
FileFlex/
├── index.html                 # Application markup, favicon links, and script imports
├── styles.css                 # Design tokens, light/dark themes, responsive layout, toasts
├── script.js                  # State management, codecs, PDF->DOCX, GB/TB streaming engine
├── site.webmanifest           # Web app manifest referencing 192x192 & 512x512 icons
├── favicon.ico                # Multi-size ICO (16x16, 32x32, 48x48) from icons/logo.jpg
├── icons/
│   ├── logo.jpg               # Brand logo
│   ├── favicon-16x16.png      # 16x16 PNG favicon
│   ├── favicon-32x32.png      # 32x32 PNG favicon
│   ├── favicon-48x48.png      # 48x48 PNG favicon
│   ├── apple-touch-icon.png   # 180x180 Apple touch icon
│   ├── icon-192.png           # 192x192 manifest icon
│   ├── icon-512.png           # 512x512 manifest icon
│   ├── audio.svg
│   ├── document.svg
│   ├── error.svg
│   ├── image.jpg
│   ├── image.svg
│   └── video.svg
└── vendor/                    # Self-hosted client-side libraries (no CDN required)
    ├── omggif.js              # Animated GIF89a decoder & encoder
    ├── UTIF.js                # TIFF decoder & encoder
    ├── heic2any.min.js        # HEIC/HEIF decoder
    ├── jszip.min.js           # ZIP/OOXML archive reader & writer
    ├── pdf-lib.min.js         # PDF structure optimizer
    ├── pdf.min.js             # PDF text, image, and page renderer
    └── pdf.worker.min.js      # PDF.js background web worker
```

---

## Getting Started

Because FileFlex uses Web Workers (`pdf.worker.min.js`) and modern browser APIs (`CompressionStream`, `showSaveFilePicker`), serve the directory over HTTP rather than opening `index.html` via `file://`.

```bash
# Using Node.js serve
npx serve . -l 3000

# Or using Python
python -m http.server 3000
```

Then open [http://localhost:3000](http://localhost:3000) in Chrome, Edge, or Firefox.

---

## Browser Compatibility & Limitations

- **Direct GB/TB Disk Streaming (`> 2 GB`)**: Requires a Chromium-based browser (Chrome / Edge) supporting `window.showSaveFilePicker` over `localhost` or `https://`. Browsers without this API support lossless zero-copy `Blob` downloads up to **2 GB**.
- **AVIF Encoding**: If the user's browser does not support `canvas.toBlob('image/avif')`, FileFlex automatically falls back to **WebP** with a matching `.webp` extension.
- **HEIC/HEIF Output**: Browsers cannot natively encode HEIC; uploaded `.heic`/`.heif` files are decoded via `heic2any` and exported as **JPEG** (or the user's selected output format).
- **Scanned PDFs**: PDFs containing only scanned page images (without a text layer) will export those page images into the `.docx` document; OCR is not performed client-side.
