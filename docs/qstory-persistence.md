# QStory — perzistencija i izvor istine

**Status:** u radu (audit, srpanj 2026)  
**Povezano:** [architecture-db-first.md](architecture-db-first.md)

---

## Pravilo

Montažni sadržaj projekta mora biti u **`qnc_project.db`** (Rust API). UI drži samo **cache snapshota** (`runtime.state` preko `qstory-state-store.js`) i **ephemeral** stanje sesije.

Cilj: pri ponovnom otvaranju projekta korisnik nastavlja bez gubitka već sređenog rada. **Trenutno** to vrijedi za sve što je eksplicitno spremljeno u bazu; dio rada u tijeku još nije.

---

## Što je u bazi (čita se / piše kroz API)

Snapshot: `GET /api/qstory/state` → `qstory-state-store.read()` → `runtime.state`.

| Podatak | Pohrana | Akcije (primjeri) |
|---------|---------|-------------------|
| Segmenti (ton/off), IN/OUT, clip, virtual shot | `qstory_parts` | `qstory.part.create`, `update`, `delete`, `reorder`, `mark_in`, `mark_out` |
| Markeri i pozicije | `qstory_markers` | `qstory.marker.create`, `update`, `move`, `delete` |
| Marker slotovi | materializirani iz markera | `qstory.marker_slot.select` |
| Pokrivanja (covers) | `qstory_covers` | `qstory.cover.create`, `update`, `delete`, `select` |
| Virtualni kadrovi (nakon Save) | `virtual_shots` | `POST /api/qstory/virtual-shot` + reload |
| Odabir segmenta / kadra / slota / covera | `qstory_state.selected_*` | `qstory.part.select`, `shot.select`, … |
| Draft / commit metapodaci | `qstory_state.draft_updated_at`, `committed_at` | `qstory.commit` |

Sve navedene mutacije u frontendu idu kroz `qstory-commands.runMutation` → `state-store.write()` → `ctx.action` → SQLite → `commitSnapshot` → render.

---

## Što još nije u bazi (runtime only)

Ovo živi u `runtime` objektu (`qnc-qstory.js`) i **briše se** na `project:changed` ili `onDestroy`. Nije paralelni izvor istine za montažu, ali **nije perzistirano** — pri zatvaranju taba ili restartu nestaje.

| Runtime polje | Modul(i) | Što korisnik može izgubiti |
|---------------|----------|----------------------------|
| `sourceDraft` | `qstory-source-mode.js` | IN/OUT u All source editoru ako **nije** pritisnut Save (virtual shot) |
| `sourceClipId`, `sourceMode` | `qstory-source-mode.js`, transport | koji klip je bio otvoren; All vs Virtual prikaz |
| `playheadByPart`, `globalPlayheadSec` | `qstory-playhead.js`, lifecycle | pozicija playheada na timelineu |
| `selectedMarkerId` | `qstory-commands.js`, lifecycle | koji marker je bio u fokusu za ←/→ (sama pozicija markera **jest** u bazi) |
| `activeIoTarget` | commands, source-mode, lifecycle | koji IN/OUT pin je bio aktivan (vrijednosti IN/OUT na segmentu **jesu** u bazi nakon `mark_in` / `mark_out`) |
| `quickCoverMode` | `qstory-transport.js` | UI prekidač Quick B |
| Playback sesija (`playing`, `playToken`, …) | `qstory-playback.js` | namjerno — reprodukcija, ne montaža |

**Najveći rizik u praksi:** nespremljeni `sourceDraft` (rad na virtualnom kadru prije Save).

---

## Transport iznimke (nije drugi workflow model)

Sljedeći pozivi zaobilaze `state-store.write`, ali ne drže zaseban montažni model:

| Poziv | Datoteka | Napomena |
|-------|----------|----------|
| `POST /api/qstory/virtual-shot` | `qstory-commands.js` (`saveSourceSelection`) | nakon uspjeha slijedi `write` ili `read` |
| `GET` filmstrip / waveform | `qstory-source-mode.js` (`refreshSourceAssets`) | obogaćuje `runtime.state.filmstrip_clips` za prikaz |
| `POST /api/qstory/timeline/build` | `qstory-source-mode.js` | priprema timeline klipa na serveru |
| `GET /api/qstory/export/xml` | `qstory-commands.js` | jednokratni export |

Filmstrip podaci potječu iz API-ja/DB; cache se spaja u snapshot pri `read()` ili in-place tijekom pollinga.

---

## Arhitektura cache-a

```
SQLite (qnc_project.db)
  ↑ read/write
qstory-state-store.js  →  runtime.state  (jedini snapshot cache)
  ↑
qstory-commands / lifecycle / render / view-models
```

Orkestrator (`qnc-qstory.js`) **ne** zove `ctx.api` / `ctx.action` direktno — provjerava `scripts/db-first-guard.ps1`.

QStory ne koristi SDK `ctx.store`; ekvivalent je `qstory-state-store` + `commitSnapshot`.

---

## Planirano (odgođeno — evaluacija u radu)

Ako nastavak projekta u praksi pokaže gubitke, cilj je perzistirati u `qstory_state` (ili novoj tablici):

1. `source_draft` — `clip_id`, `in_seconds`, `out_seconds`, `playhead_sec`
2. `global_playhead_sec` (+ opcionalno `playhead_by_part` JSON)
3. `source_clip_id`, `source_mode`
4. centralizirati preostale `QNC.api` pozive kroz deklarirane `backend.actions`

Do tada ponašanje ostaje kako je u kodu; ovaj dokument služi kao referenca što **jest** vs **nije** trajno u bazi.

---

## Provjera

```powershell
.\scripts\db-first-guard.ps1
```

Ručno: otvori projekt → sredi segmente/markere → zatvori → ponovo otvori (sadržaj u bazi ostaje). Za `sourceDraft` bez Save: očekivano gubitak IN/OUT nakon restarta.
