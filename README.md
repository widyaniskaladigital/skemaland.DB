<div align="center">

# SkemaLens

**Pembaca & Manajer Database SQL + NoSQL Interaktif dengan AI Co-Builder**  
*Lightweight, interactive SQL & NoSQL database explorer, Monaco query manager, ERD studio, and multi-provider AI workspace.*

<p>
  <a href="#bahasa-indonesia"><strong>🇮🇩 Bahasa Indonesia</strong></a> •
  <a href="#english"><strong>🇬🇧 English</strong></a> •
  <a href="#konfigurasi-ai-provider--ai-provider-settings"><strong>🤖 AI Setup</strong></a> •
  <a href="#menjalankan-secara-lokal--quick-start"><strong>🚀 Quick Start</strong></a>
</p>

<p>
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=0B1020" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-7.0-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-8.3-646CFF?style=flat-square&logo=vite&logoColor=white" alt="Vite" />
  <img src="https://img.shields.io/badge/Monaco_Editor-SQL_%26_NoSQL-007ACC?style=flat-square&logo=visualstudiocode&logoColor=white" alt="Monaco Editor" />
  <img src="https://img.shields.io/badge/Tauri_Rust-Desktop_%26_Android-FFC131?style=flat-square&logo=tauri&logoColor=0B1020" alt="Tauri" />
  <img src="https://img.shields.io/badge/Multi--AI-Gemini_%7C_Ollama_%7C_OpenAI--Compat-E11D48?style=flat-square" alt="Multi AI Provider" />
</p>

<br />

<img src="public/assets/docs/hero.jpg" alt="SkemaLens Workspace — SQL & NoSQL Explorer, Monaco Editor, and AI Co-Builder" width="100%" />

</div>

---

<a id="bahasa-indonesia"></a>

## 🇮🇩 Bahasa Indonesia

**SkemaLens** adalah aplikasi manajemen dan eksplorasi database modern berbasis web (serta siap dikemas ke **Desktop & Android via Tauri/Rust**). Dibangun untuk developer Indonesia maupun global yang membutuhkan antarmuka cepat, ringan, interaktif, dan mendukung **SQL sekaligus NoSQL** dalam satu ruang kerja.

### ✨ Fitur Unggulan

- **Monaco Editor Cerdas (SQL & NoSQL)** — Dilengkapi *autocomplete* kontekstual yang membaca driver database aktif, nama tabel/collection, kolom, tipe data, *foreign key*, serta kata kunci SQL/NoSQL secara otomatis.
- **Visual Query Builder & CRUD Langsung** — Bangun query secara visual tanpa hafal sintaks, lalu tambah (*add*), ubah (*edit/update*), dan hapus (*delete*) record langsung di tabel atau collection.
- **Diagram ERD Interaktif & Sinkronisasi DBML** — Visualisasi relasi tabel & collection lengkap dengan tata letak otomatis, deduplikasi relasi otomatis, serta impor/ekspor skrip **DBML** yang kompatibel dengan [dbdiagram.io](https://dbdiagram.io).
- **Manajer Objek Database Lengkap** — Buat, edit, dan kelola **Procedure, Function, Trigger, View** untuk SQL maupun **Validator & Aggregation Pipeline** untuk NoSQL.
- **Impor & Ekspor Berbasis Checklist** — Aktifkan mode checklist di *tree view* untuk menghapus atau mengekspor 1 tabel, multi-tabel, 1 database (lengkap dengan fungsi/skema saja/data saja), hingga multi-database. Tombol **`+`** tepat di atas daftar database memudahkan impor langsung ke koneksi tujuan.
- **Visualisasi Data SVG Ringan** — Ubah hasil query menjadi grafik batang, garis, atau donat SVG yang tajam dan responsif tanpa membebani memori.
- **Tema Kustom & Anime Semangat** — Pengaturan tampilan terpadu (*Setting popup*) yang mencakup bahasa, preset tema gelap/terang/Anime Semangat bergaya kaca transparan, unggah latar belakang kustom, serta animasi partikel yang bisa diatur.
- **Multi-Platform (Web, Desktop, Android)** — Menggunakan jembatan runtime adaptif (`runtimeBridge`) sehingga bisa berjalan dengan backend Node.js/Express di web maupun **Rust/Tauri** di desktop & Android tanpa ketergantungan Node saat memuat driver native.

<div align="center">
  <img src="public/assets/docs/erd.jpg" alt="SkemaLens Interactive ERD Diagram Showcase" width="92%" />
  <p><em>Visualisasi diagram relasi (ERD) gelap yang bersih dengan koneksi ortogonal dan sinkronisasi DBML.</em></p>
</div>

### 🗄️ Database & Format yang Didukung

| Kategori | Engine / Format | Keterangan |
| :--- | :--- | :--- |
| **SQL Relasional** | SQLite, PostgreSQL, MySQL, MariaDB | Intropeksi skema, CRUD, DDL, View, Trigger, Procedure/Function |
| **SQL Terdistribusi & Time-Series** | CockroachDB, TimescaleDB, TiDB, ClickHouse | Query Monaco, eksplorasi tabel, dan analisis visual |
| **NoSQL & Key-Value** | MongoDB, Redis | Eksplorasi collection/key, query filter & pipeline, validator dokumen |
| **Berkas Lokal** | CSV, JSON, SQL Dump (`.sql`), SQLite (`.db`) | Impor cepat langsung ke workspace lokal tanpa setup server |

---

<a id="konfigurasi-ai-provider--ai-provider-settings"></a>

## 🤖 Pengaturan AI Provider / AI Provider Settings

<div align="center">
  <img src="public/assets/docs/architecture.jpg" alt="SkemaLens Multi-Database and Multi-AI Architecture" width="92%" />
  <p><em>Arsitektur modular: beragam engine database terhubung melalui SkemaLens ke penyedia AI pilihan Anda.</em></p>
</div>

SkemaLens memiliki **AI Co-Builder** untuk merancang skema, menghasilkan query SQL/NoSQL, memperbaiki error, hingga menjelaskan isi database. Anda bisa memilih dan mengatur provider langsung dari menu **Pengaturan (⚙️) → Tab AI Provider**:

| Provider | Model Default / Preset | Pengaturan Tersedia |
| :--- | :--- | :--- |
| **Google Gemini** | `gemini-helium` (default), `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, atau **Model Kustom** | Opsional `Base URL / Gateway Proxy`, `Thinking Level` (`minimal` / `low` / `medium` / `high`), `Max Tokens`, `Timeout`, `Bahasa Jawaban`, dan `System Prompt` kustom |
| **Ollama (Lokal)** | `qwen2.5-coder:7b`, `llama3.1:8b`, `deepseek-coder-v2`, dll. | `Base URL` (mis. `http://localhost:11434`), `Endpoint Path`, `Temperature`, `Max Tokens`, `Timeout`, `System Prompt` |
| **OpenAI-Compatible** | Preset instan: **OpenRouter**, **Groq**, **DeepSeek**, **LM Studio**, **vLLM** | `Base URL`, `Endpoint Path` (default `/chat/completions`), model bebas, `Temperature`, `Max Tokens`, `Timeout`, `System Prompt` |

> **🔒 Keamanan API Key:** Demi keamanan, SkemaLens **tidak pernah** meminta atau menyimpan API key di browser/frontend. Semua kredensial dikonfigurasi melalui file `.env` atau *Secrets* server. Di tab **AI Provider**, tersedia indikator status server serta tombol **"Tes Koneksi & Cek Model AI"** untuk memastikan URL, API key, dan model sudah siap pakai.

### Variabel Lingkungan (`.env`)

Salin `.env.example` menjadi `.env` lalu isi sesuai provider yang Anda gunakan:

```env
# Port server (opsional, default: 3000)
PORT=3000

# Google Gemini API key (direkomendasikan untuk AI Co-Builder)
GEMINI_API_KEY=

# Token Bearer generik untuk provider OpenAI-compatible (vLLM, LM Studio, LiteLLM, proxy kustom)
AI_PROVIDER_API_KEY=

# Opsional: key spesifik per provider (otomatis terdeteksi dari host Base URL)
OPENAI_API_KEY=
OPENROUTER_API_KEY=
GROQ_API_KEY=
DEEPSEEK_API_KEY=
```

---

<a id="menjalankan-secara-lokal--quick-start"></a>

## 🚀 Menjalankan Secara Lokal / Quick Start

**Prasyarat / Prerequisites:** Node.js 20+ (opsional: Rust & Tauri CLI untuk build desktop/Android)

```bash
# 1. Clone & install dependencies
git clone https://github.com/widyaniskaladigital/skemalandDB.git
cd skemalandDB
npm install

# 2. Siapkan environment variables
cp .env.example .env
# Edit .env and fill in GEMINI_API_KEY or your preferred provider key

# 3. Jalankan mode pengembangan (port 3000)
npm run dev

# 4. Build produksi
npm run build
npm run start
```

### Pengujian Unit / Unit Tests

```bash
npx tsx --test src/utils/*.test.ts server/*.test.ts
```

### Build Desktop & Android (Rust / Tauri)

```bash
# Desktop development & production build
npm run tauri:dev
npm run tauri:build

# Android initialization & APK/AAB build
npm run tauri:android:init
npm run tauri:android:build
```

---

<a id="english"></a>

## 🇬🇧 English

**SkemaLens** is a lightweight, interactive **SQL & NoSQL** database reader and manager built with React 19, TypeScript, Monaco Editor, and an Express/Tauri hybrid backend. It lets developers explore schemas, run smart autocompleted queries, edit records inline, design ERDs with dbdiagram.io-compatible DBML, and collaborate with configurable AI providers — all inside one clean workspace.

### ✨ Key Features

- **Smart Monaco Query Editor (SQL & NoSQL)** — Context-aware autocomplete dynamically reads your active database driver, tables/collections, columns, data types, foreign keys, and dialect keywords.
- **Visual Query Builder & Inline CRUD** — Compose SQL or NoSQL queries visually and add, edit, update, or delete records straight from the results grid.
- **Interactive ERD & DBML Studio** — Auto-arranged schema diagrams with automatic duplicate-relation cleanup and two-way **DBML** import/export compatible with [dbdiagram.io](https://dbdiagram.io).
- **Database Programmable Objects** — Create, edit, and manage **Procedures, Functions, Triggers, and Views** for SQL, plus **Validators & Aggregation Pipelines** for NoSQL.
- **Checklist-Based Import & Export** — Toggle checklist mode directly in the tree view to delete or export a single table, multiple tables, an entire database (full with routines / schema-only / data-only), or multiple databases. Use the **`+`** button above the database list to import straight into your target connection.
- **Lightweight SVG Charts** — Instant bar, line, and donut visualizations rendered cleanly in SVG without heavy chart bundles.
- **Custom Themes & Anime Glass Mode** — Unified Settings modal combining language switcher (ID/EN), theme presets (including an energetic translucent anime-inspired theme), custom background imagery, and adjustable animations.
- **Web, Desktop & Android Ready** — Ships with an adaptive runtime bridge supporting both Node.js/Express on the web and **Tauri (Rust)** for native desktop and Android builds without bundling Node.js.

### 🛠️ Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS 4, Monaco Editor, Lucide Icons
- **Backend / Bridge:** Express 4, `tsx`, `@google/genai` (Interactions API), Tauri / Rust bridge
- **AI Support:** Google Gemini (`gemini-helium`, `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, custom model slugs, optional proxy `baseUrl`, `thinking_level`), Ollama, and OpenAI-compatible gateways (`OpenRouter`, `Groq`, `DeepSeek`, `LM Studio`, `vLLM`)
- **Security:** API keys live strictly in server environment variables (`.env` / server Secrets) — never stored or prompted in the client UI

### 🧪 Scripts Reference

| Command | Description |
| :--- | :--- |
| `npm run dev` | Start development server on `http://localhost:3000` |
| `npm run build` | Build production frontend bundle |
| `npm run start` | Run production server (`server.ts`) |
| `npm run lint` | Type-check codebase with `tsc --noEmit` |
| `npx tsx --test src/utils/*.test.ts server/*.test.ts` | Run all unit tests |
| `npm run tauri:dev` / `npm run tauri:build` | Run or bundle native Desktop app (Rust/Tauri) |
| `npm run tauri:android:init` / `npm run tauri:android:build` | Initialize or build Android package (Rust/Tauri) |

---

<div align="center">
  <p>Dibuat dengan semangat untuk komunitas developer Indonesia &amp; global 🚀</p>
  <p><em>Crafted for the Indonesian &amp; global developer community.</em></p>
</div>
