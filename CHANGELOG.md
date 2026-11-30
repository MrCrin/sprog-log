# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Added
- Shared sleep tracking with a persistent start/stop timer, manual entries, editing and deletion. Sleep periods cannot overlap and only one timer can be active.
- A Sleep view with a scrollable timeline, local day boundaries and a shared configurable day start. The existing Weight and Milestones tabs remain in the Tracking view.
- JSON exports for individual sections or all data, plus validated, atomic imports. Exports omit active sleep, PINs, sessions and device theme preferences.
- Focused tests for backup validation, sleep intervals and timeline boundaries, including daylight-saving transitions.

### Changed
- Backup imports replace the sections present in the file instead of adding weight measurements; omitted sections remain unchanged. Existing weight-only backups remain supported.
- Start/stop timer requests are now durable: an unconfirmed intent is kept in `localStorage`, retried with backoff, replayed when the tab becomes visible again, and handed to `navigator.sendBeacon` if the page is hidden or torn down mid-request. The button shows three pulsing dots until the server answers and a tick on success before fading to the new action, with the confirmed start time announced to screen readers; routine progress and success use no message boxes. The timer button keeps a fixed height and the active-sleep edit control keeps its slot, so the card and everything below it never shift between states. A 409 "Sleep is already active" is reported as an already-running timer instead of a dead end.
- Each timer request logs one line (`[sleep] start ok id=… ip=…`) so the host's log viewer can show whether an attempt reached the server; no table, payload or in-app log was added.
- Expired PIN sessions now say so instead of showing the bare word "locked".

## [1.3.1]

### Fixed
- Unlocking with an existing PIN no longer fails with "Something went wrong": `POST /api/unlock` returned a 204 with no body, which the frontend tried to parse as JSON and threw on. The endpoint now returns `{ status: 'unlocked' }`, and the fetch helper tolerates empty response bodies.

## [1.3.0]

### Added
- PIN access gate to keep a deployment private without user accounts. The frontend and all `/api/*` data endpoints are locked until a session is unlocked. On first run (or when an existing deployment upgrades to this version with no PIN configured), the app starts in *setup mode* and the first visitor creates a PIN, stored in Postgres as an `scrypt` hash in a new `app_settings` table. Unlocking sets a signed `httpOnly` cookie that keeps the device unlocked for 30 days. An optional `APP_PIN` env var overrides the stored PIN for recovery, and changing the effective PIN invalidates existing sessions. Failed unlock attempts are rate-limited per IP (5 failures = 15-minute lockout).

## [1.2.0]

### Added
- Milestones now support optional long-form `details` text (up to 2000 characters) in addition to the short title (`description`), for recording extra context about what happened. Shown in Milestone History behind an expand/collapse toggle so the list stays scannable.
- Selectable milestone icons: a curated set of ~24 inline icons (trophy, star, heart, smile, footprints, tooth, moon, bath, feeding bottle, food, crawling, walking, hand, waving, sitting, rolling, speech, music, book, camera, sun, gift, sparkle, medal). The "Add/Edit Milestone" form now has a clickable icon button (default trophy) that opens a picker grid; the chosen icon is used both in the chart marker and the History list, falling back to trophy for any milestone saved before this feature.

### Changed
- Replaced the floating hover tooltips (for both weight points and milestone markers) with a single fixed detail box under the growth chart. Hovering or tapping a weight point or a milestone marker updates the box's contents with a fast, smooth cross-fade instead of showing a tooltip that follows the cursor; the box keeps showing the last selection instead of clearing when the pointer leaves the chart, and starts out showing the most recent weight entry.
- The weight detail box shows the measured/predicted weight with lb/oz and exact centile, plus the reference centile weights (2nd-98th) for that date, all in one place.
- Milestone chart markers are now drawn using the milestone's chosen icon instead of a fixed purple star.
- The selected milestone marker now has a visible active state: its dashed reference line becomes bolder and its icon badge lifts slightly with a thicker ring, so it's clear which milestone is selected on touch devices where there's no hover state.

### Fixed
- The icon picker popover no longer overflows off the right edge of the screen on mobile: the icon field stays left-aligned instead of being pushed to the end of the row, and the popover's width is clamped to the viewport.

## [1.1.1]

### Changed
- **Mobile layout overhaul**: the main container now fills the screen edge-to-edge on mobile (no card background, border, rounded corners, or shadow), with that card styling still applied from `md` breakpoints up. Outer/inner container padding is reduced for a more compact layout on all screen sizes.
- **Reorganized page structure**: the growth chart is a permanent fixture pinned to the top of the page. Below it, the weight tools (Prediction Settings / Add Measurement / History) and milestone tools (Add Milestone / History) are grouped into a single bordered container with a "Weight" / "Milestones" tab strip attached to its header, so only one group is visible at a time instead of both stacking vertically. These top-level tabs use a flat, underlined style that's visually distinct from the pill-shaped sub-tabs inside each panel.
- **Chart width and alignment**: on mobile, the chart's card background/border is dropped and its internal margins and Y-axis gutter width are tightened so the plot area lines up with the left/right edges of the heading and tabbed container below it, instead of leaving extra whitespace on either side.
- **Chart X-axis ticks**: replaced the auto-generated ticks (a mash of irregular calendar dates taken from data points) with explicit month/week ticks — a labeled tick at every whole month of age ("Birth", "1mo", "2mo", ...) plus unlabeled weekly tick marks in between. Month ticks are drawn noticeably longer than week ticks to be visually distinct.
- **Chart Y-axis**: weight labels now show kilograms (e.g. "4.5kg") instead of grams, to take up less horizontal space.
- **Header**: renamed from "{Child}'s Weight Tracker" to "{Child}'s Sprog Log" (also updates the browser tab title), and removed the "Track {Child}'s growth against standard percentiles" sub-heading.

## [1.1.0]

### Added
- Developmental milestones feature:
  - New `milestones` table and `GET/POST/PUT/DELETE /api/milestones` endpoints for logging a milestone `date` and free-text `description`.
  - "Add Milestone" and "History" tabs for adding, editing, and deleting milestones (mirrors the existing measurement add/edit/delete UX).
  - Milestones are plotted on the growth chart as a vertical marker line with a star icon at the top; hovering the star shows the milestone's date and description.
  - The chart's visible date range now extends automatically to include the latest logged milestone, so a milestone logged after the most recent weight entry is never hidden off the edge of the graph.
- Tabbed containers on the main page: growth tracking (Prediction Settings / Add Measurement / History) and milestones (Add Milestone / History) are now switchable tab groups instead of stacked sections, keeping the chart's position unchanged.

## [1.0.0]

_Baseline captured retroactively when this changelog was introduced._

### Added
- Initial release of Sprog Log, a baby weight tracker with WHO growth centiles.
- Onboarding flow to set up a child profile (name, birth date, sex), editable later via a settings modal.
- Weight measurement logging with add, edit, and delete support, backed by a Postgres `measurements` table and `GET/POST/PUT/DELETE /api/measurements` endpoints.
- Growth chart (Recharts) plotting logged weight against UK-WHO percentile bands (2nd-98th), with exact centile calculation via WHO LMS parameters.
- Configurable growth prediction: a linear trendline computed from a user-selected window of recent entries, projected forward by a user-selected number of weeks.
- Measurement History list showing weight in grams, lb/oz, and exact centile per entry.
- JSON export/import of profile and measurement data.
