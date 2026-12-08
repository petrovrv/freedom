# Smart home

The Home app (ext/1 shell, SPEC §3.6a): a responsive room dashboard at
/x/smart-home/home, a tile in the launcher, with the Zigbee pairing button on the page.
The tray shows a small chip only while pairing runs and for a minute after its result. Sockets and lights use explicit on/off actions; thermostat targets
respect device and installation limits. Sensors are read-only. No AI job is started.

The owner has access by default. To share the dashboard, set smartHome.members in
install.json to an explicit comma-separated list of environment IDs and reinstall.
Pairing remains owner-only. Other authenticated users cannot read or control the home.

The homehub 0.3.0 tool provides home-worker, supervised by Bridge on the owner PC.
It reads Home Assistant through its REST API and uses the existing SSH connection
for Zigbee MQTT. Credentials stay in the PC keyring. The PC must be online.

Local configuration: %LOCALAPPDATA%/AIWorkbench/homehub/dashboard.json (override
HOMEHUB_DASHBOARD_CONFIG). Contains ha {url,keyring:[service,account]} and entities:
an object keyed by entity ID, with name, room, actions, optional note and temperature
limits. Only explicitly configured devices are exposed; never upload all HA attributes.
Optional plan: {floors:[{id,name,w,h,outline:[[x,y]...],rooms:[{name,room,x,y,w,h}],
lines:[{kind:door|window|wall,x1,y1,x2,y2}]}]} in any unit, y down. The page then opens on a
floor plan: a room whose `room` matches the room of entities is coloured by its temperature
sensor (or thermostat), shows humidity, target, presence and an open window, and has a 💡 button
per light/socket (same command path as the cards); a click on the room opens its cards in the list.
The worker (homehub 0.3.2+) sends the plan only when the server copy differs (planHash); both
sides keep only numbers in range and short labels (8 floors, 80 rooms, 300 lines, 64 KB).
The configuration contains no credentials and is not part of the public module.

Commands expire after 20 seconds. Server claim is persisted before delivery; a lost
response or worker crash is reported as uncertain rather than replayed. HA acceptance
and the device's reported state are shown separately. Stale states disable controls.
Thermostats open a compact panel on the plan: 16 °C, Auto and a numeric target with step buttons. Auto is available only with a locally configured reset script. The homehub worker can route targets through an allowlisted HA script to preserve installation-specific manual overrides and schedules. Manual expiry is displayed when configured; manual valves remain read-only.

Pairing opens a 300-second window (254-second finite coordinator lease, renewed only
for the remaining time). A successful non-retained interview from this session turns
the button (and the tray chip) green and closes joining. Click while searching to stop.

Install: check/sign this folder, update homehub, then freedom_modules.py install
modules/smart-home --enable. Disable the module to remove UI and stop its worker.
Already-issued Zigbee leases expire by themselves in at most 254 seconds.

Validation: homehub/test_home_control.py and test_pairing.py (16 tests);
tests/dashboard.php (16 checks); headless browser rendering, filters, edit preservation,
command payload, narrow-screen layout and stale-state disabling; independent review.
Live verification reads states only; physical commands require a user action.

API references:
- https://developers.home-assistant.io/docs/api/rest/
- https://www.zigbee2mqtt.io/guide/usage/mqtt_topics_and_messages.html

Plan markers: entity `positions` repeats the same circuit at up to 16 points; `symbol` selects floor/table/ceiling glyphs. Binary window/door entities with `at` show read-only contact markers, including unknown and stale states. A shared circuit keeps one command and multiple synchronized buttons.

Radiator colours: green means the thermostat target exceeds its current temperature; red takes priority for an active latched room boiler request. Configure a read-only binary sensor in the same room with `short: "Запрос котла"`. Both radiators in a shared room use the same request; a pair of requesting rooms both turn red until their individual requests clear. Grey means no heat need, unknown/stale data has a dashed outline. Manual radiator on-state is green (incidental heat), not a boiler request.

Radiator size and output (0.14.0, homehub 0.8.0+): `length` (metres along the wall) draws the radiator at its real length on the plan. `heat: {"power": "sensor.…_power", "inlet": "sensor.…_inlet"}` names two Home Assistant sensors; the plan shows their live values next to the radiator ("935 Вт · 46°", grey "0 Вт" when it gives no heat) and in its tooltip. The sensors themselves are the installation's own (for example a template P = K·(Tmean − Tair)^1.3); without `heat` nothing is shown.

Manual radiator target term (0.15.0, homehub 0.9.0+): under the radiator controls «Держать» chooses «до смены расписания» (the installation script picks the next schedule change, as before) or «до времени» with a time field (default now + 1 hour, editable; a time already past today means tomorrow). It applies to «Задать» and «16 °C». The page sends `until` (integer Unix seconds); the server and the worker accept it only for a climate `set_temperature`, in the future and at most 7 days ahead, and the worker passes it to the dashboard script as the variable `until`. The choice appears only when the worker reports `attrs.until` (homehub 0.9.0+ sets it when the dashboard script declares the field `until` in Home Assistant); otherwise the server refuses `until` (`until_not_supported`). The mode line names another day ("до завтра 07:30"). In the reference installation the scripts also keep the explicit deadline in `input_datetime.<room>_manual_fixed_until`, so schedule and presence events do not cancel it.

Numeric temperature helpers (input_number) use a separate water control panel and fixed locally configured scripts. Standard resets to the installation default; the installation owns session expiry. Such helpers never use direct input_number actions.

Tag probability map (0.11.0, homehub 0.7.0+): with dashboard.json `bleMap` the worker sends the recent packets of a
BLE tag (a pet's collar) per receiver and, once per change, the public map (plot, house, shed, street, zones,
receivers with positions and path-loss parameters; no addresses). Op `home_ble_map` (same access as home_state)
returns them; the page (ui/dogmap.js) keeps a Bayes grid: path loss with wall/floor losses, "not heard" as weak
evidence, motion blur, fences (outside the plot, street and `prior_areas` the probability is suppressed every step).
Since 0.12.0 inner walls come from the plan rooms (model `inner_wall_db` per brick wall, max `inner_walls_max` 4;
the house outline stays per receiver `wall_db`), a plan with an upper floor adds an upstairs layer inside the house
(`floor_h`, `upstairs_share`, `stairs_rate`; `floor_db` applies when tag and receiver are on different floors), and
a heard RSSI weaker than the model has the wider spread `sigma_low_db` (a lying dog shades its collar).
Since 0.12.1 the walls also hold the dog and a weak reading is no proof of distance: the motion blur crosses the
house outline only at `wall_pass` (0.2), and a reading up to `block_db` (28) below the model is as likely as one on it
(`block_w` 1: the dog lying on its collar), so the silence of the other receivers and the walls decide.
A view «Где <name>» shows the cloud, 50/80/95 % contours, zone shares and receivers over the ground floor plan
(same frame), and a chip in the "who is home" row. Rough model: zones, not coordinates. Test: tests/dogmap.cjs.

The header shows a live miniature floor plan and the same posterior-mean red marker as the full map. It reuses the map model and hides the marker on stale or failed reads.

Radiator controls (0.16.0, homehub 0.9.1+): a manual radiator may list `controls` in dashboard.json, switches of the same room that steer it (for example «Гостиной пользуются»: on means the room is used, off means it is not). A click on such a radiator on the plan opens the same dialog as an automatic one, with the radiator and those switches; they get no 💡 lamp button on the plan. A manual radiator without controls still opens its room in the list.

Radiator on/off badge (0.18.1, homehub 0.9.4+): a radiator entity may name an on/off entity `"active"` in dashboard.json (input_boolean, switch or binary_sensor) that tells whether the house actively heats the room, for example `"active": "switch.living_room_in_use"`: only then may the boiler flow rise for the living room, otherwise the flow stays as low as the other rooms allow. The plan shows a plain badge over the radiator: green «ВКЛ», grey «ВЫКЛ», «?» without fresh data; the radiator keeps its own colour and output (it still warms at a low flow). Without `active` nothing changes. Test: `node tests/onoff-browser.cjs`.

Quick switches in the tray (0.18.0, homehub 0.9.3+): a switch or input_boolean with both turn_on and turn_off may carry
`"tray": "lounge"` in dashboard.json. The tray (header of CO Web, also on a phone) then shows it as an icon button next
to the mini map, up to three of them: grey = off, orange with heat waves = on, dimmed while the command runs or the home
is offline. One click toggles it through the same home_control path as the Home page (every household member with
access to the home, not only the owner). This is a deliberate exception to the "no action buttons in the tray" rule of
ext/1: the owner asked for a one-click manual switch. Icons: `lounge` (floor lamp, armchair, radiator). Unknown icon
names are ignored. Test: `node tests/tray-browser.cjs`.

Doors (0.19.0, matching homehub worker required): plan lines may use `kind: "door"` or
`"garage"`, `entity` for the position source, `hinge: 1|2` for the hinge endpoint,
and `swing: 90|-90` for rotation in screen coordinates (y down). A bound contact loses
its old marker. Closed leaves span the opening; open doors rotate at the hinge;
garage leaves disappear when not closed. Missing, stale or unknown state has a dashed
leaf and a question mark, including doors without a sensor. Door gaps mask wall strokes.

A garage line may name `control`, an explicitly configured switch with `kind: "garage"`,
`actions: ["pulse"]`, and `attrs.position_state: "closed"|"not_closed"`. The button opens
the relay card. The person presses «Нажать пульт» and confirms; this may move or stop
the drive, so no direction is promised. The server requires fresh data, relay off,
confirmation and a matching expected position. These checks are repeated by the
worker immediately before one switch.turn_on; commands expire and are never replayed.
Tests mock all hardware commands: `node tests/doors-browser.cjs`, `php tests/doors.php`.

## Display languages (0.20.0)

The Home page language selector offers Russian (default) and Dutch. Selection is local
to the open page: the sandbox does not provide same-origin storage. Switching languages
rebuilds the presentation and preserves unsaved temperature/deadline inputs, without sending a command or
changing canonical entity IDs, room links, action names, state values or safety checks.

`ui/i18n.js` contains the UI catalogs and exact-string fallback. Add a catalog through
`homeI18n.register(code, catalog)` and a matching selector option for another language.
Unknown strings retain their original text. Names configured by the household belong
in its private worker `dashboard.json`, not in the public module:

```json
{"translations":{"nl":{"Example room":"Voorbeeldkamer","Example lamp":"Voorbeeldlamp"}}}
```

These are display dictionaries: include exact room/floor names, entity names, notes,
short labels, state-value labels and plan annotations. Keep canonical `room`, `id`,
`short` and control fields unchanged. The worker sends `translations` and a
`translationsHash`; the exchange returns that hash and `home_state` returns the dictionary.
The server bounds it to 128 KiB of UTF-8 source/target text, 16 language codes,
1,000 entries per language and 2,000 characters per source/translation. All translated content is rendered as text.

Dynamic text uses the same private dictionary as a phrase catalog: after exact matches,
the UI substitutes longest matching phrases in a single pass, at Unicode word boundaries.
Only trimmed keys containing letters and no digits participate in this fallback;
numeric readings and thresholds, unmatched text and whitespace outside phrases stay
unchanged. For example, a dictionary entry for a comfort-mode phrase translates that
phrase after any live temperature without storing temperature-specific strings.
Substitution is case-sensitive, literal (no regular expressions in configuration),
does not match inside words and never recursively translates the replacement text.
The built-in UI catalog remains exact-only. `node tests/i18n.cjs` covers these rules.

Validation: `node tests/i18n-browser.cjs` exercises RU/NL round trips, translated private
labels, canonical room filtering and command identity, garage confirmation/cancellation,
and disabled stale controls. `php tests/i18n.php` checks dictionary input boundaries.
