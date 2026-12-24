"use strict";
const DAYS = ["월", "화", "수", "목", "금"];
const TABS = { home: "홈", line: "노선", compare: "비교", settings: "설정" };
const now = new Date(); // 화면을 연 날. 날이 바뀐 뒤 다시 보면 새로 연다(맨 아래)
const today = DAYS[now.getDay() - 1]; // 주말이면 undefined
const $ = (id) => document.getElementById(id);
let view = null;
let tab = "home";
// 고른 것. bus · station · option 이 null 이면 그 요일의 추천을 따른다.
const chosen = { day: today || "월", bus: null, station: null, option: null };

/** 글은 모두 textContent 로 넣는다. */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "style") Object.assign(node.style, value);
    else if (key in node && !key.startsWith("aria")) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}
function icon(name) {
  const node = $("icons").content.querySelector(`[data-icon="${name}"]`).cloneNode(true);
  node.setAttribute("aria-hidden", "true");
  return node;
}

// ---------- 자료 읽기와 다시 계산 (서버 없는 판) ----------
// 설정에 따라 바뀌는 값만 여기서 센다. analyze.py · server.py 와 같은 값이 나와야 하며 tests/test_site.py 가 견준다.
// 바꾼 설정은 이 기기의 localStorage 에만 두고 어디로도 보내지 않는다.

const SETTINGS_KEY = "bus-7007-settings";
const COLLECT_AGAIN = "";
const emptyGuide = () => el("div", { className: "card" }, "아직 자료가 없습니다.");
let published = null; // data.json

async function loadView() {
  try {
    const response = await fetch("data.json");
    if (!response.ok) throw new Error();
    published = await response.json();
  } catch {
    throw new Error("자료를 불러오지 못했습니다. 인터넷 연결을 확인하고 다시 여세요.");
  }
  let settings = cleanSettings({}), problem = null;
  try {
    settings = cleanSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}"));
  } catch {
    problem = "저장된 설정을 읽지 못해 기본값으로 보여 줍니다. 설정을 다시 저장하세요.";
  }
  return buildView(settings, problem);
}

async function saveSettings(raw) {
  const settings = cleanSettings(raw);
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    throw new Error("설정을 이 기기에 저장하지 못했습니다. 브라우저의 사이트 데이터 저장이 막혀 있는지 확인하세요.");
  }
  return buildView(settings, null);
}

/** 설정을 확인하고 기본값과 다른 것만 남긴다. */
function cleanSettings(raw) {
  const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  const home = raw?.home_minutes || {}, minutes = raw?.option_minutes || {};
  if (![raw, home, minutes].every(isObject)) throw new Error("설정 모양이 올바르지 않습니다.");
  const check = (value, label) => {
    if (!Number.isInteger(value) || value < 0 || value > 180) throw new Error(`${label}은 0부터 180까지의 숫자(분)로 적으세요.`);
    return value;
  };
  const { form } = published;
  const cleaned = { home_minutes: {}, option_minutes: {} };
  const target = raw.target_arrival ?? form.target_arrival;
  if (target !== form.target_arrival) {
    if (!/^(0[6-9]|1[01]):[0-5][0-9]$/.test(target)) throw new Error("도착 목표 시각은 06:00부터 11:59 사이로 적으세요. 아침 버스만 집계합니다.");
    cleaned.target_arrival = target;
  }
  if (raw.station_id != null) {
    if (!form.stations.some((s) => s.id === raw.station_id)) throw new Error("타는 정류소를 목록에서 고르세요.");
    cleaned.station_id = raw.station_id;
  }
  for (const { id } of form.stations) {
    if (home[id] != null) cleaned.home_minutes[id] = check(home[id], "집에서 걷는 시간");
  }
  for (const { id, minutes_after } of form.options) {
    if (minutes[id] != null && minutes[id] !== minutes_after) cleaned.option_minutes[id] = check(minutes[id], "내린 뒤 걸리는 시간");
  }
  return cleaned;
}

function buildView(settings, problem) {
  const { trips, form, summary, ...rest } = published;
  const target = settings.target_arrival ?? form.target_arrival;
  const options = form.options.map((o) => ({ ...o, edited: o.id in settings.option_minutes, minutes_after: settings.option_minutes[o.id] ?? o.minutes_after }));
  const recount = (cell, groups) => {
    const bit = 1 << form.stations.findIndex((s) => s.id === cell.station_id);
    const counted = groups.flatMap((group) => trips[`${group}${cell.bus}`]).filter(([stations]) => stations & bit);
    return { ...cell, ...countArrivals(counted, cell.options, options, clockMinutes(target) * 60) };
  };
  const results = summary.results.map((cell) => recount(cell, [cell.weekday]));
  const special = { ...summary.special,
    groups: summary.special.groups.map((cell) => recount(cell, cell.group === "near" ? ["near"] : DAYS)),
    // 자료에는 내린 시각이 들어 있다. 내린 뒤 걸리는 시간을 더해 목적지 도착으로 바꾼다.
    outliers: summary.special.outliers.map((o) => ({ ...o,
      arrive: o.arrive && toClock((clockMinutes(o.arrive) + options.find((option) => option.id === o.option_id).minutes_after) * 60) })) };
  const recommendations = {};
  for (const day of DAYS) {
    const pick = recommend(results.filter((c) => c.weekday === day), settings);
    recommendations[day] = { ...pick, headline: headline(day, target, pick) };
  }
  return { ...rest, settings_problem: problem, recommendations, summary: { ...summary, results, special },
    form: { ...form, target_arrival: target, station_id: settings.station_id ?? null, home_minutes: settings.home_minutes, options } };
}

// 파이썬과 같은 반올림: 딱 가운데면 짝수 쪽으로 간다.
function roundEven(value) {
  const low = Math.floor(value), rest = value - low;
  return rest > 0.5 || (rest === 0.5 && low % 2 === 1) ? low + 1 : low;
}
// 0 이상 1 이하의 비율을 소수 셋째 자리까지. 딱 가운데인 값은 홀수/16 뿐이다.
const round3 = (rate) => ((rate * 16) % 2 === 1 ? roundEven(rate * 1000) / 1000 : Number(rate.toFixed(3)));
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const twoDigits = (value) => String(value).padStart(2, "0");
function toClock(value) {
  const seconds = roundEven(value);
  return [seconds / 3600, (seconds / 60) % 60, seconds % 60].map((part) => twoDigits(Math.floor(part))).join(":");
}
function clockMinutes(clock) {
  const [hour, minute, second = 0] = clock.split(":").map(Number);
  return hour * 60 + minute + second / 60;
}
/** 앞쪽 값부터 견주어 가장 큰 것. 모두 같으면 먼저 나온 것. */
function maxBy(items, keys) {
  return items.reduce((best, item) => {
    const a = keys(item), b = keys(best), i = a.findIndex((value, n) => value !== b[n]);
    return i >= 0 && a[i] > b[i] ? item : best;
  });
}

/** analyze.py 의 summarize_option · pick_best. trips: [정류소 표시, 방법마다 내린 시각(초) 또는 null] */
function countArrivals(trips, counts, options, target) {
  const arrive = trips.map(([, ...alight]) => alight.map((seconds, i) => (seconds === null ? null : seconds + options[i].minutes_after * 60)));
  const known = (rows, i) => rows.map((row) => row[i]).filter((seconds) => seconds !== null);
  const onTime = (list) => list.filter((seconds) => seconds <= target).length;
  const filled = counts.map((count, i) => {
    const list = known(arrive, i), days = onTime(list);
    return { ...count, arrival_days: list.length, on_time_days: days, on_time_rate: list.length ? round3(days / list.length) : null,
      arrive_time_mean: list.length ? toClock(mean(list)) : null };
  });
  const usable = filled.map((o, i) => i).filter((i) => filled[i].arrival_days);
  if (!usable.length) return { options: filled, best_option_id: null };
  const common = arrive.filter((row) => usable.every((i) => row[i] !== null));
  const best = maxBy(usable, (i) => {
    const list = known(common.length ? common : arrive, i);
    return [onTime(list) / list.length, -mean(list)];
  });
  return { options: filled, best_option_id: filled[best].option_id };
}

/** server.py 의 be_at_stop */
function beAtStop(cell) {
  const deviation = cell.time_stdev_seconds;
  return Math.trunc(clockMinutes(cell.time_mean) - (deviation === null ? 5 : Math.max(2, (deviation * 2) / 60)));
}

/** server.py 의 choose_stop */
function chooseStop(cells, walks) {
  const leave = (c) => beAtStop(c) - walks[c.station_id];
  const sure = cells.filter((c) => c.seat_available_rate >= published.sure_seat_rate);
  if (sure.length) return [maxBy(sure, (c) => [leave(c), c.seats_mean]), "near"];
  return [maxBy(cells, (c) => [c.seat_available_rate, leave(c), c.seats_mean]), "full"];
}

/** server.py 의 recommend */
function recommend(cells, settings) {
  const { good_rate, few_days } = published;
  const best = (c) => c.options.find((o) => o.option_id === c.best_option_id);
  const score = (c) => round3(c.seat_available_rate * best(c).on_time_rate);
  const enough = (c) => Math.min(c.sample_days, c.seat_days, best(c).arrival_days) >= few_days;
  const { station_id: station, home_minutes: walks } = settings;
  const allowed = station ? [station] : Object.keys(walks); // 비었으면 모든 정류소
  let usable = cells.filter((c) => c.seat_days && c.time_mean && best(c) && (!allowed.length || allowed.includes(c.station_id)));
  if (!usable.length) return { status: "none" };
  if (usable.some(enough)) usable = usable.filter(enough);
  const good = usable.filter((c) => best(c).on_time_rate >= good_rate);
  const solid = good.filter((c) => score(c) >= good_rate);
  let cell = solid.length ? maxBy(solid, (c) => [c.bus, score(c), c.seats_mean])
    : good.length ? maxBy(good, (c) => [score(c), c.bus, c.seats_mean])
      : maxBy(usable, (c) => [best(c).on_time_rate, -clockMinutes(best(c).arrive_time_mean), c.seat_available_rate]);
  let reason = station ? "chosen" : "seats";
  if (allowed.length && !station) [cell, reason] = chooseStop(usable.filter((c) => c.bus === cell.bus), walks);
  const beThere = beAtStop(cell), walk = walks[cell.station_id];
  const clock = (minutes) => `${twoDigits(Math.floor(minutes / 60))}:${twoDigits(minutes % 60)}`;
  return { status: best(cell).on_time_rate >= good_rate ? "good" : "hard", bus: cell.bus, station_id: cell.station_id, reason, score: score(cell),
    on_time_rate: best(cell).on_time_rate, few_days: !enough(cell), be_at_stop: clock(beThere), leave_home: walk === undefined ? null : clock(beThere - walk) };
}

/** server.py 의 headline */
function headline(day, target, pick) {
  if (pick.status === "none") return `${day}요일은 추천할 자료가 없습니다`;
  if (pick.status === "good" && pick.score >= published.good_rate) return `${day}요일은 이 버스를 추천합니다`;
  if (pick.status === "good") return `${day}요일은 앉아서 ${target}에 맞출 확실한 버스가 없습니다. 그나마 이 버스가 가장 낫습니다.`;
  if (pick.on_time_rate === 0) return `${day}요일은 ${target}에 맞출 버스가 없습니다. 가장 가까운 이 버스로는 ${target}에 맞추기 어렵습니다.`;
  return `${day}요일은 ${target}에 확실히 맞출 버스는 없습니다. 도착 비율이 가장 나은 이 버스는 ${Math.trunc(pick.on_time_rate * 100 + 0.5)}%입니다.`;
}

// 인터넷이 끊겨도 열리게 한다. 등록하지 못해도 화면은 그대로 쓸 수 있다.
globalThis.navigator?.serviceWorker?.register("sw.js", { updateViaCache: "none" }).catch(() => {});

// ---------- 값 읽기 ----------

const percent = (rate) => (rate === null ? "-" : `${Math.round(rate * 100)}%`);
const toSeconds = (clock) => clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
const hhmm = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const busTime = (clock) => (clock ? clock.slice(0, 5) : "-"); // 버스 시각은 내림: 늦게 나가지 않게
const arriveMinutes = (clock) => Math.ceil(toSeconds(clock) / 60); // 도착 시각은 올림: 일러 보이지 않게
const spread = (seconds) => (seconds === null ? "" : `±${Math.max(1, Math.round(seconds / 60))}분`);
const signed = (value, plus = "+") => (value > 0 ? `${plus}${value}` : `${value}`).replace("-", "−");
const riders = (count) => (count < 0 ? "0명 이하" : `${count}명`); // 최소 · 최대에 쓴다. 음수는 내린 사람이 더 많은 날이다
const few = (days) => days > 0 && days < view.few_days && el("span", { className: "tag" }, "표본 적음");
/** 빈자리가 하나도 없던 날. 비율은 소수 셋째 자리까지라 날 수로 되돌려도 어긋나지 않는다. */
const fullDays = (cell) => `${cell.seat_days}일 중 ${Math.round(cell.seat_days * (1 - cell.seat_available_rate))}일 만석`;
const minutesKind = (option) => (option.edited ? "직접 넣은 값" : option.estimated === false ? "확인한 값" : "어림값");
const stationOf = (id) => view.form.stations.find((s) => s.id === id);
const optionOf = (id) => view.form.options.find((o) => o.id === id);
const alightOf = (option) => view.summary.alight_stations.find((s) => s.id === option.station_id);
const cellOf = (day, bus, station) =>
  view.summary.results.find((c) => c.weekday === day && c.bus === bus && c.station_id === station);

const dateText = (date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
/** 평일이 공휴일(holiday)이거나 그 전날(before) · 다음날(after) · 사이(between)인지. 공휴일 목록에 없는 해가 걸리면 unknown.
 *  analyze.py 의 near_holiday 와 같은 기준이다: 주말을 건너뛴 앞뒤 평일을 본다. */
function dayKind(date, { years, names }) {
  const nearest = (step) => {
    const day = new Date(date);
    do day.setDate(day.getDate() + step); while (day.getDay() % 6 === 0);
    return day;
  };
  const before = nearest(-1), after = nearest(1);
  const [was, is, next] = [before, date, after].map((day) => names[dateText(day)]);
  const missing = [date, before, after].map((day) => day.getFullYear()).find((year) => !years.includes(year));
  if (is && years.includes(date.getFullYear())) return { kind: "holiday", text: is };
  if (missing) return { kind: "unknown", year: missing };
  if (was && next) return { kind: "between", text: `공휴일 사이에 낀 날(${was} · ${next})` };
  const beside = (day) => Math.round(Math.abs(day - date) / 864e5) === 1; // 주말을 건너뛰었으면 「전날」이 아니라 「앞 평일」
  if (next) return { kind: "before", text: `${next} ${beside(after) ? "전날" : "바로 앞 평일"}` };
  return was ? { kind: "after", text: `${was} ${beside(before) ? "다음날" : "바로 다음 평일"}` } : { kind: "usual" };
}
const groupOf = (group, bus, station) => view.summary.special.groups.find((c) => c.group === group && c.bus === bus && c.station_id === station);

/** 지금 보고 있는 버스와 정류소 */
function current() {
  const pick = view.recommendations[chosen.day];
  return {
    pick,
    bus: chosen.bus ?? pick.bus ?? view.summary.buses[0].bus,
    station: chosen.station ?? pick.station_id ?? view.form.station_id ?? view.form.stations[0].id,
  };
}

function seatLevel(cell) {
  if (cell.seats_mean === null) return el("span", { className: "tag" }, "모름");
  if (cell.seats_mean < 5 || cell.seat_available_rate < view.good_rate) return el("span", { className: "tag bad" }, "적음");
  return cell.seats_mean < 10 ? el("span", { className: "tag" }, "보통") : el("span", { className: "tag good" }, "여유");
}

function sampleText(cell) {
  const parts = [cell.filled_days && `채움 ${cell.filled_days}`, cell.unknown_seat_days && `모름 ${cell.unknown_seat_days}`].filter(Boolean);
  return `표본 ${cell.sample_days}일${parts.length ? ` (${parts.join(" · ")})` : ""}`;
}

// ---------- 공통 조각 ----------

function chips(label, items, selected, onPick) {
  return el("div", { className: "chips", role: "group", "aria-label": label }, items.map(({ value, text, note, name }) =>
    el("button", { type: "button", className: "chip", "aria-pressed": String(value === selected), "aria-label": name,
      "data-key": `${label}:${value}`, onclick: () => { onPick(value); render(); } }, text, note && el("small", {}, note))));
}
const dayChips = () => chips("요일", DAYS.map((d) => ({ value: d, text: d, note: d === today && "오늘", name: `${d}요일${d === today ? ", 오늘" : ""}` })),
  chosen.day, (day) => Object.assign(chosen, { day, bus: null, station: null, option: null }));
const busChips = (bus, timeOf) => chips("버스", view.summary.buses.map((b) => {
  const note = `평균 ${busTime(timeOf(b.bus))}`;
  return { value: b.bus, text: `${b.bus}번째`, note, name: `아침 ${b.bus}번째 버스, ${note}` };
}), bus, (value) => { chosen.bus = value; });

function table(heads, rows) {
  return el("table", {}, el("thead", {}, el("tr", {}, heads.map((h) => el("th", { scope: "col" }, h)))),
    el("tbody", {}, rows.map(([head, ...cells]) => el("tr", {}, el("th", { scope: "row" }, head), cells.map((c) => el("td", {}, c))))));
}

// ---------- 홈 ----------

/** 오늘이 공휴일이거나 그 앞뒤 날이면 추천 위에 알린다. 추천 숫자는 바꾸지 않는다. */
function todayNotice(bus, station, optionId) {
  if (chosen.day !== today) return null;
  const { kind, text } = dayKind(now, view.holidays);
  if (kind === "usual" || kind === "unknown") return null;
  const usual = `아래 추천은 평소 ${today}요일 값입니다.`;
  if (kind === "holiday") return el("p", { className: "alert today" }, el("b", {}, `오늘은 공휴일(${text})입니다. `), `공휴일에 다닌 버스는 세지 않았습니다. ${usual}`);
  const cell = bus && groupOf("near", bus, station);
  const rate = cell && cell.options.find((o) => o.option_id === optionId).on_time_rate;
  return el("p", { className: "alert today" }, el("b", {}, `오늘은 ${text}입니다. `),
    cell?.sample_days ? `공휴일 앞뒤 날 이 버스는 평균 ${busTime(cell.time_mean)}, 빈자리 ${cell.seats_mean ?? "-"}석, ${view.form.target_arrival} 도착 ${percent(rate)}였습니다(${cell.sample_days}일뿐이라 참고만). ` : "공휴일 앞뒤 날의 자료가 없습니다. ",
    usual);
}

function fact(label, value, note) {
  return el("div", {}, el("dt", {}, label), el("dd", {}, value, el("small", {}, note)));
}

/** 이 정류소를 고른 까닭 */
function reasonLine(pick, cell) {
  if (pick.reason === "chosen") return el("p", { className: "reason" }, "설정에서 직접 고른 정류소입니다.");
  if (pick.reason === "seats") return el("a", { className: "reason", href: "#settings" }, "걷는 시간을 넣으면 집에서 가까운 정류소를 추천합니다");
  const single = Object.keys(view.form.home_minutes).length === 1;
  if (pick.reason === "near") {
    return el("p", { className: "reason" }, single ? "걷는 시간을 넣은 한 곳이고, 자리가 거의 항상 있던 곳입니다." : "자리가 거의 항상 있는 곳 가운데 집에서 가장 늦게 나가도 됩니다.");
  }
  return el("p", { className: "alert" }, `이 정류소에서 만석인 날이 있었습니다(${fullDays(cell)}). ${single ? "걷는 시간을 넣은 곳이 여기뿐입니다."
    : "걷는 시간을 넣은 곳에는 자리가 거의 항상 있는 곳이 없어, 빈자리가 있던 날이 가장 많은 곳을 골랐습니다."}`);
}

function homeTab() {
  const { pick } = current();
  const { data } = view.summary;
  const target = view.form.target_arrival;
  const good = pick.status === "good" && pick.score >= view.good_rate;
  const verdict = el("p", { className: good ? "verdict" : "verdict no" }, icon(good ? "check" : "alert"), el("span", {}, pick.headline));
  const top = [el("p", { className: "sub" }, `자료 ${data.first_date} ~ ${data.last_date} 평균 · 실시간 아님`), dayChips()];
  if (pick.status === "none") {
    return [...top, todayNotice(), el("div", { className: "card" }, verdict,
      el("p", { className: "sub" }, "빈자리와 도착 시각을 함께 아는 날이 없습니다. 다른 요일이나 정류소를 골라 보세요."))];
  }
  const cell = cellOf(chosen.day, pick.bus, pick.station_id);
  const option = optionOf(chosen.option ?? cell.best_option_id);
  const arrival = cell.options.find((o) => o.option_id === option.id);
  const isBest = option.id === cell.best_option_id;
  const hero = el("div", { className: "card" }, verdict,
    el("p", { className: "clock" }, el("b", {}, busTime(cell.time_mean)),
      el("span", { className: "sub" }, `평균 시각 ${spread(cell.time_stdev_seconds)}`, el("br"), `아침 ${cell.bus}번째 버스`)),
    el("p", { className: "where" }, stationOf(cell.station_id).name),
    el("dl", { className: "facts" },
      fact("정류소에 나가 있을 시각", pick.be_at_stop, "이르게 오는 날에 대비"),
      fact(`${target}까지 도착한 날`, percent(arrival.on_time_rate), `${arrival.arrival_days}일 가운데 · ${isBest ? "가장 나은 방법" : "고른 방법"}`),
      fact("평균 빈자리", `${cell.seats_mean}석`, `가장 적은 날 ${cell.seats_min}석`),
      fact("빈자리가 있던 날", percent(cell.seat_available_rate), `${cell.seat_available_rate < 1 ? fullDays(cell) : `${cell.seat_days}일 가운데`}${cell.filled_days ? ` (채움 ${cell.filled_days})` : ""}`)),
    reasonLine(pick, cell),
    pick.few_days && el("p", { className: "alert" }, `표본이 ${view.few_days}일보다 적어 믿기 어렵습니다. (빈자리 ${cell.seat_days}일, 도착 ${arrival.arrival_days}일)`),
    cell.unknown_seat_days > 0 && el("p", { className: "alert" }, `빈자리를 모르는 날이 ${cell.unknown_seat_days}일 더 있습니다. 만석이었을 수 있습니다.`),
    cell.seat_available_rate < view.good_rate && el("p", { className: "alert" }, "자리가 없어 못 탈 수 있습니다."));
  return [...top, todayNotice(cell.bus, cell.station_id, option.id), hero, routeCard(pick, cell, option, arrival),
    el("h2", { className: "section" }, "내리는 방법"),
    cell.options.map((o) => optionCard(o, o.option_id === option.id, o.option_id === cell.best_option_id)),
    el("details", { className: "card" }, el("summary", {}, "추천 계산법"), el("p", { className: "sub" }, howText(pick)))];
}

function howText(pick) {
  const limit = percent(view.good_rate);
  const walks = Object.keys(view.form.home_minutes).length > 0;
  const scope = view.form.station_id ? "직접 고른 정류소에서만 고릅니다. " : walks ? "걷는 시간을 넣은 정류소에서만 고릅니다. " : "";
  const stop = walks && !view.form.station_id ? ` 정류소는 그 버스에서 빈자리가 있던 날이 ${percent(view.sure_seat_rate)} 이상인 곳 가운데 집에서 나갈 시각이 가장 늦은 곳이고, 그런 곳이 없으면 빈자리가 있던 날의 비율이 가장 높은 곳입니다.` : "";
  return scope + (pick.status === "good"
    ? `도착 비율이 ${limit} 이상인 버스 가운데 「빈자리가 있던 비율 × 도착 비율」이 ${limit} 이상인 가장 늦은 버스를 고르고, 없으면 이 값이 가장 큰 버스를 고릅니다. 이 버스는 ${percent(pick.score)}입니다. 두 일이 서로 상관없다고 보고 곱한 어림값입니다.`
    : `도착 비율이 ${limit} 이상인 버스가 없어, 도착 비율이 가장 높고 가장 빨리 닿는 버스를 보여 줍니다.`) + stop;
}

function routeCard(pick, cell, option, arrival) {
  const step = (time, name, title, note, ride) => el("li", { className: ride ? "ride" : "" },
    el("time", {}, time), icon(name), el("div", {}, el("b", {}, title), el("div", { className: "sub" }, note)));
  const arrive = arrival.arrive_time_mean && arriveMinutes(arrival.arrive_time_mean);
  return el("div", { className: "card" }, el("ol", { className: "path", "aria-label": "가는 길" },
    step(pick.leave_home ?? "–", "home", "집에서 나가기",
      pick.leave_home ? "걷는 시간을 뺀 시각" : el("a", { href: "#settings" }, "걷는 시간 넣기")),
    step(pick.be_at_stop, "bus", stationOf(cell.station_id).name, `나가 있을 시각 · 버스는 평균 ${busTime(cell.time_mean)}`, true),
    step(arrive ? hhmm(arrive - option.minutes_after) : "–", "bus", alightOf(option).name, "내리는 곳 · 평균", true),
    step(arrive ? hhmm(arrive) : "–", "flag", "목적지", `평균 · 내린 뒤 ${option.minutes_after}분 (${minutesKind(option)})`)));
}

function optionCard(arrival, selected, best) {
  const option = optionOf(arrival.option_id);
  return el("button", { type: "button", className: "choice", "aria-pressed": String(selected), "data-key": `option:${option.id}`,
    onclick: () => { chosen.option = option.id; render(); } },
  el("b", {}, option.name, " ", best && el("span", { className: "tag pick" }, "가장 나음")),
  el("span", { className: "rate" }, percent(arrival.on_time_rate)),
  el("span", { className: "sub" }, `내린 뒤 ${option.minutes_after}분 · ${minutesKind(option)}`, el("br"),
    arrival.arrival_days ? `목적지 평균 ${hhmm(arriveMinutes(arrival.arrive_time_mean))}` : "도착 자료 없음"),
  el("span", { className: "sub" }, `${view.form.target_arrival}까지`, el("br"), `${arrival.arrival_days}일`,
    arrival.arrival_estimated_days > 0 && ` (어림 ${arrival.arrival_estimated_days})`, " ", few(arrival.arrival_days)));
}

// ---------- 노선 ----------

function lineTab() {
  const { pick, bus, station } = current();
  const stops = view.form.stations.map((s) => {
    const cell = cellOf(chosen.day, bus, s.id);
    const picked = pick.bus === bus && pick.station_id === s.id;
    return el("li", { className: picked ? "picked" : "" },
      el("div", { className: "head" }, el("b", {}, s.name), el("b", {}, cell.time_mean ? `평균 ${busTime(cell.time_mean)}` : "–")),
      picked && el("span", { className: "tag pick" }, pick.status === "good" ? "추천 정류소" : "가장 나은 정류소"),
      el("div", { className: "seat" }, seatLevel(cell),
        cell.seats_mean === null ? "빈자리 자료 없음" : `남은 빈자리 평균 ${cell.seats_mean}석`, few(cell.sample_days)),
      el("p", { className: "sub" }, `빈자리가 있던 날 ${percent(cell.seat_available_rate)} · ${sampleText(cell)}`),
      cell.net_increase_mean === null ? el("p", { className: "sub" }, "타는 인원 자료 없음")
        : el("p", { className: "riders" }, el("b", {}, `타는 인원 평균 ${signed(cell.net_increase_mean, "")}명`),
          el("span", {}, `최소 ${riders(cell.net_increase_min)} · 최대 ${riders(cell.net_increase_max)}`)));
  });
  const ends = cellOf(chosen.day, bus, station).options.filter((o) => o.arrival_days)
    .map((o) => ({ option: optionOf(o.option_id), arrival: o }))
    .sort((a, b) => alightOf(a.option).seq - alightOf(b.option).seq)
    .map(({ option, arrival }) => el("li", {}, el("div", { className: "head" }, el("b", {}, alightOf(option).name),
      el("b", {}, `평균 ${hhmm(arriveMinutes(arrival.arrive_time_mean) - option.minutes_after)}`)),
    el("p", { className: "sub" }, "내리는 곳 ", few(arrival.arrival_days))));
  const reference = view.summary.settings.reference_station_id;
  return [dayChips(), busChips(bus, (n) => cellOf(chosen.day, n, reference).time_mean),
    el("p", { className: "sub" }, `버스 단추의 시각은 ${chosen.day}요일 ${stationOf(reference).name} 평균입니다.`),
    el("div", { className: "card" }, el("ol", { className: "stops", "aria-label": "정류소 순서" }, stops,
      ends.length > 0 && el("li", { className: "gap" }, "분당 쪽으로 이어집니다"), ends)),
    el("p", { className: "sub section" }, `여유 10석 이상, 보통 5석 이상, 적음은 5석 미만이거나 빈자리가 있던 날이 ${percent(view.good_rate)} 미만입니다. 빈자리는 승객이 탄 뒤에 남은 자리입니다.`),
    el("p", { className: "sub section" }, "「채움」은 카드 기록이 없어 앞 정류소 빈자리를 쓴 날, 「모름」은 빈자리를 알 수 없어 뺀 날입니다.")];
}

// ---------- 비교 ----------

/** 월~금을 합친 평균 시각. 날이 많은 요일에 그만큼 무게를 둔다. */
function weekMean(bus, station) {
  const known = DAYS.map((day) => cellOf(day, bus, station)).filter((c) => c.time_mean);
  const days = known.reduce((sum, c) => sum + c.sample_days, 0);
  return days ? hhmm(Math.floor(known.reduce((sum, c) => sum + toSeconds(c.time_mean) * c.sample_days, 0) / days / 60)) : null;
}

function compareTab() {
  const { bus, station } = current();
  const cells = DAYS.map((day) => cellOf(day, bus, station));
  const best = (cell) => cell.options.find((o) => o.option_id === cell.best_option_id);
  const card = (title, note, plot, value, days) => el("div", { className: "card" }, el("h2", {}, title), el("p", { className: "sub" }, note),
    el("div", { className: "rows" }, cells.map((cell) => {
      const on = cell.weekday === chosen.day ? "on" : "";
      const shown = value(cell);
      return [el("span", { className: on }, cell.weekday), el("span", { className: `plot ${on}` }, shown !== null && plot(cell)),
        el("span", { className: `value ${on}` }, shown ?? "없음", " ", few(days(cell)))];
    })));
  const bar = (share) => el("i", { className: "bar", style: { width: `${share * 100}%` } });
  const most = Math.max(1, ...cells.map((c) => c.seats_mean || 0));
  const reach = (cell, sign) => toSeconds(cell.time_mean) + sign * (cell.time_stdev_seconds || 0);
  const known = cells.filter((c) => c.time_mean);
  const low = Math.min(...known.map((c) => reach(c, -1))) - 60, high = Math.max(...known.map((c) => reach(c, 1))) + 60;
  const at = (seconds) => ((seconds - low) / (high - low)) * 100;
  const crowd = Math.max(1, ...cells.map((c) => c.net_increase_max ?? 0));
  const across = (count) => (Math.max(0, count) / crowd) * 100; // 가로줄은 0명에서 시작한다
  const negative = cells.filter((c) => c.net_increase_negative_days).map((c) => `${c.weekday} ${c.net_increase_negative_days}일`);
  return [busChips(bus, (n) => weekMean(n, station)),
    el("label", { className: "select" }, el("span", { className: "sub" }, "타는 정류소 (버스 단추의 시각은 이 정류소의 월~금 평균)"),
      el("select", { "data-key": "compare-station", onchange: (e) => { chosen.station = e.target.value; render(); } },
        view.form.stations.map((s) => el("option", { value: s.id, selected: s.id === station }, s.name)))),
    card("평균 시각", "가로줄은 날마다 달라지는 폭(표준편차)입니다.",
      (c) => [el("i", { className: "range", style: { left: `${at(reach(c, -1))}%`, right: `${100 - at(reach(c, 1))}%` } }),
        el("i", { className: "dot", style: { left: `${at(toSeconds(c.time_mean))}%` } })],
      (c) => c.time_mean && busTime(c.time_mean), (c) => c.sample_days),
    card("평균 빈자리", "승객이 탄 뒤에 남은 자리입니다.", (c) => bar(c.seats_mean / most), (c) => (c.seats_mean === null ? null : `${c.seats_mean}석`), (c) => c.seat_days),
    card("빈자리가 있던 날", "한 자리라도 남아 있던 날의 비율입니다.", (c) => bar(c.seat_available_rate), (c) => (c.seat_available_rate === null ? null : percent(c.seat_available_rate)), (c) => c.seat_days),
    card("타는 인원", `점은 평균, 가로줄은 가장 적은 날부터 가장 많은 날까지입니다.${negative.length ? ` 「0명 이하」는 내린 사람이 더 많은 날이 있다는 뜻입니다(${negative.join(", ")}).` : ""}`,
      (c) => [el("i", { className: "range", style: { left: `${across(c.net_increase_min)}%`, right: `${100 - across(c.net_increase_max)}%` } }),
        el("i", { className: "dot", style: { left: `${across(c.net_increase_mean)}%` } })],
      (c) => (c.net_increase_mean === null ? null : [`${signed(c.net_increase_mean, "")}명`, el("small", {}, `${riders(c.net_increase_min)}~${riders(c.net_increase_max)}`)]),
      (c) => c.net_increase_days),
    card(`${view.form.target_arrival}까지 도착한 날`, "가장 나은 방법으로 내렸을 때, 버스에 탄 경우입니다.", (c) => bar(best(c).on_time_rate), (c) => (best(c) ? percent(best(c).on_time_rate) : null), (c) => best(c)?.arrival_days ?? 0),
    specialCards(bus, station),
    el("details", { className: "card" }, el("summary", {}, "자세한 표본 수"),
      table(["요일", "표본", "채움", "모름", "최소 빈자리", "도착", "도착 어림"], cells.map((c) => [c.weekday, `${c.sample_days}일`, `${c.filled_days}일`, `${c.unknown_seat_days}일`,
        c.seats_min === null ? "-" : `${c.seats_min}석`, `${best(c)?.arrival_days ?? 0}일`, `${best(c)?.arrival_estimated_days ?? 0}일`])),
      el("p", { className: "sub" }, "채움은 앞 정류소 빈자리를 쓴 날, 모름은 빈자리를 알 수 없어 뺀 날, 도착 어림은 내린 시각을 앞뒤 정류소로 어림한 날입니다.")),
    el("details", { className: "card" }, el("summary", {}, "알아 둘 것"), noteList())];
}

/** 평균에서 뺀 공휴일 앞뒤 날, 평균에 넣어 둔 튀는 날, 계절 */
function specialCards(bus, station) {
  const { special, data } = view.summary;
  const usual = groupOf("usual", bus, station), near = groupOf("near", bus, station);
  const option = optionOf(chosen.option ?? usual.best_option_id ?? near.best_option_id ?? view.form.options[0].id);
  const rate = (cell) => percent(cell.options.find((o) => o.option_id === option.id).on_time_rate);
  const seats = (cell) => (cell.seats_mean === null ? "-" : `${cell.seats_mean}석`);
  const crew = (cell) => (cell.net_increase_mean === null ? "-" : `${signed(cell.net_increase_mean, "")}명`);
  const days = data.near_holiday_days;
  const season = special.seasons.find((s) => s.bus === bus && s.station_id === station);
  const outliers = special.outliers.filter((o) => o.bus === bus && o.station_id === station && o.option_id === option.id);
  const part = (o, name, label, value) => value !== null && el(o.outliers.includes(name) ? "b" : "span", {},
    `${label} ${value} (${signed(Math.round(o.differences[name] / 60))}분)`);
  return [el("h2", { className: "section" }, "특별한 날"),
    el("p", { className: "sub section-note" }, `아침 ${bus}번째 버스, ${stationOf(station).name}에서 타고 「${option.name}」로 갈 때입니다.`),
    el("div", { className: "card" }, el("h2", {}, "공휴일 앞뒤 날"),
      el("p", { className: "sub" }, `자료에 있는 전날 ${days.before}일, 다음날 ${days.after}일, 사이에 낀 날 ${days.between}일입니다. 요일별 평균과 추천에서 뺐습니다.`),
      table(["", "평소", "공휴일 앞뒤"], [
        ["평균 시각", busTime(usual.time_mean), busTime(near.time_mean)],
        ["평균 빈자리", seats(usual), seats(near)],
        ["타는 인원 평균", crew(usual), crew(near)],
        ["빈자리가 있던 날", percent(usual.seat_available_rate), percent(near.seat_available_rate)],
        [`${view.form.target_arrival}까지 도착한 날`, rate(usual), rate(near)],
        ["표본", `${usual.sample_days}일`, `${near.sample_days}일`]]),
      el("p", { className: "alert" }, `공휴일 앞뒤 날은 표본이 ${near.sample_days}일뿐이라 요일로 나누지 않았습니다. 참고만 하세요.`)),
    el("div", { className: "card" }, el("h2", {}, "튀는 날"),
      el("p", { className: "sub" }, "평소 날 가운데 유난히 달랐던 날입니다. 실제로 있었던 일이라 평균과 비율에 그대로 들어 있습니다. 까닭은 자료에 없습니다."),
      outliers.length ? el("ul", { className: "odd" }, outliers.map((o) => el("li", {}, el("b", {}, `${o.date} (${o.weekday})`), o.estimated && el("span", { className: "tag" }, "어림 섞임"),
        el("div", { className: "parts" }, part(o, "time", "버스", o.time && busTime(o.time)), part(o, "ride", "탄 시간", o.ride_seconds === null ? null : `${Math.round(o.ride_seconds / 60)}분`),
          part(o, "arrive", "목적지", o.arrive && hhmm(arriveMinutes(o.arrive))))))) : el("p", {}, "튀는 날이 없습니다."),
      outliers.length > 0 && el("p", { className: "sub" }, "괄호는 그 요일 중앙값과의 차이이고, 굵은 글씨가 기준을 넘은 값입니다.")),
    el("div", { className: "card" }, el("h2", {}, "계절"),
      el("p", { className: "sub" }, "평소 날의 빈자리를 계절로 나눠 견줍니다. 모두 평균에 들어 있습니다."),
      table(["", "평균 빈자리", "빈자리가 있던 날", "표본"], [["겨울 (12~2월)", season.winter], ["봄 (3~5월)", season.spring], ["여름 (6~8월)", season.summer], ["가을 (9~11월)", season.autumn]].map(([name, s]) =>
        [name, seats(s), percent(s.seat_available_rate), [`${s.seat_days}일 `, few(s.seat_days)]])))];
}

// ---------- 알아 둘 것 (어느 탭에서든 위쪽 단추로 연다) ----------

function noteList() {
  const { data, quality, notes } = view.summary;
  const short = Object.entries(quality.short_rows).map(([name, count]) => `${name} ${count}건`);
  const near = Object.values(data.near_holiday_days).reduce((a, b) => a + b, 0);
  const { kind, year } = today ? dayKind(now, view.holidays) : {};
  const other = Object.values(quality.rows_with_other_seq).reduce((a, b) => a + b, 0);
  return el("ul", {}, [
    "실시간 정보가 아니라 지난 자료의 평균입니다.",
    "자료 출처: 경기데이터드림(data.gg.go.kr)의 버스 잔여좌석 이력을 받아 직접 집계했습니다.",
    `자료의 마지막 날은 ${data.last_date}입니다. 그 뒤 바뀐 시간표나 붐빔은 담겨 있지 않습니다.`,
    `요일별 날 수: ${DAYS.map((d) => `${d} ${data.days_by_weekday[d]}일`).join(", ")}. 공휴일 ${data.excluded_holidays.length}일은 뺐습니다.`,
    near > 0 && `공휴일 바로 앞뒤 평일 ${near}일도 요일별 평균과 추천에서 빼고, 비교 탭의 「특별한 날」에 따로 보여 줍니다. 주말을 건너뛴 앞뒤 평일이 공휴일인 날입니다.`,
    "유난히 늦거나 빨랐던 날은 평균과 비율에서 빼지 않습니다. 빼면 도착 비율이 실제보다 좋아 보이기 때문입니다.",
    kind === "unknown" && `공휴일 목록에 ${year}년이 없어, 오늘이 공휴일이나 그 앞뒤 날인지 홈에 알리지 못합니다.`,
    `「표본 적음」은 ${view.few_days}일보다 적다는 뜻입니다.`,
    short.length > 0 && `전체 건수보다 모자란 정류소가 있습니다: ${short.join(", ")}`,
    other > 0 && `노선 순번이 설정과 달라 뺀 자료가 ${other}건 있습니다.`,
    quality.unmatched_trips > 0 && `어느 버스로도 묶지 못한 운행이 ${quality.unmatched_trips}건 있습니다.`,
    quality.trips_seen_only_after_boarding > 0 && `과천 쪽 기록이 없어 빈자리를 모르는 아침 운행이 모두 ${quality.trips_seen_only_after_boarding}건 있습니다.`,
    quality.years_without_holidays.length > 0 && `공휴일을 모르는 해가 섞여 있습니다: ${quality.years_without_holidays.join(", ")}`,
    ...notes,
  ].filter(Boolean).map((n) => el("li", {}, n)));
}

function infoBody() {
  if (!view?.summary) return [el("p", {}, "아직 자료가 없습니다. 자료를 받으면 빈자리 비율과 한계를 여기에 보여 줍니다.")];
  const { buses } = view.summary;
  return [el("h3", {}, `${chosen.day}요일, 빈자리가 있던 날`),
    table(["정류소", ...buses.map((b) => `${b.bus}번째`)], view.form.stations.map((s) => [s.name, ...buses.map((b) => {
      const cell = cellOf(chosen.day, b.bus, s.id);
      return [percent(cell.seat_available_rate), el("div", { className: "sub" }, `${cell.seat_days}일`), few(cell.seat_days)];
    })])),
    el("h3", { className: "section" }, "자료에 대해"), noteList()];
}

// ---------- 설정 ----------

function minutesField(name, value, label, note) {
  const input = el("input", { id: name, type: "number", name, min: 0, max: 180, step: 1, inputMode: "numeric", value: value ?? "", placeholder: "분" });
  const step = (sign, text, verb) => el("button", { type: "button", "aria-label": `${label} 1분 ${verb}`,
    onclick: () => { input.value = Math.min(180, Math.max(0, (Number(input.value) || 0) + sign)); } }, text);
  return el("div", { className: "minutes" }, el("label", { htmlFor: name }, label, note && el("div", { className: "sub" }, note)),
    el("div", {}, step(-1, "−", "줄이기"), input, step(1, "+", "늘리기")));
}

function renderForm() {
  const { form } = view;
  $("form").replaceChildren(
    el("div", { className: "card" },
      el("label", { className: "field" }, "도착 목표 시각", el("input", { type: "time", name: "target", value: form.target_arrival })),
      el("label", { className: "field" }, "타는 정류소", el("select", { name: "station" }, el("option", { value: "" }, "자동 추천"),
        form.stations.map((s) => el("option", { value: s.id, selected: s.id === form.station_id }, s.name))))),
    el("div", { className: "card" }, el("h2", {}, "집에서 정류소까지 걷는 시간(분)"),
      el("p", { className: "sub" }, `갈 만한 정류소에만 적으세요. 적은 곳 가운데 자리가 거의 항상 있고(빈자리가 있던 날 ${percent(view.sure_seat_rate)} 이상) 집에서 가장 늦게 나가도 되는 곳을 추천합니다. 비워 둔 곳은 추천하지 않습니다. 모두 비우면 빈자리가 많은 곳을 추천합니다.`),
      form.stations.map((s) => minutesField(`home:${s.id}`, form.home_minutes[s.id], s.name))),
    el("div", { className: "card" }, el("h2", {}, "내린 뒤 목적지까지 걸리는 시간(분)"),
      form.options.map((o) => minutesField(`option:${o.id}`, o.minutes_after, o.name, o.edited ? "직접 넣은 값" : o.minutes_note))),
    el("button", { type: "submit", className: "main-button" }, "저장하고 다시 계산"),
    el("p", { id: "saved", role: "status" }),
    el("button", { type: "button", className: "text-button", onclick: () => save({}) }, "기본값으로 되돌리기"));
}

function readForm() {
  const settings = { station_id: null, home_minutes: {}, option_minutes: {} };
  for (const input of $("form").elements) {
    const [kind, id] = (input.name || "").split(":");
    if (kind === "target") settings.target_arrival = input.value;
    if (kind === "station") settings.station_id = input.value || null;
    if (kind !== "home" && kind !== "option") continue;
    if (input.validity.badInput) throw new Error("걸리는 시간은 숫자로 적으세요.");
    if (kind === "option" && input.value === "") throw new Error("내린 뒤 걸리는 시간을 모두 적으세요.");
    settings[`${kind}_minutes`][id] = input.value === "" ? null : Number(input.value);
  }
  return settings;
}

function showSaved(text, wrong) {
  $("saved").className = wrong ? "wrong" : "";
  $("saved").textContent = text;
}

async function save(settings) {
  const buttons = $("form").querySelectorAll("button");
  buttons.forEach((b) => { b.disabled = true; });
  try {
    view = await saveSettings(settings);
    Object.assign(chosen, { bus: null, station: null, option: null });
    render();
    renderForm();
    showSaved("저장했습니다. 홈의 추천을 다시 계산했습니다.");
  } catch (error) {
    buttons.forEach((b) => { b.disabled = false; });
    showSaved(error.message, true);
  }
}

// ---------- 그리기와 탭 ----------

function render() {
  const key = document.activeElement?.getAttribute("data-key");
  const { summary } = view;
  const unfinished = summary ? summary.quality.unfinished_stations.length : 0;
  $("alerts").replaceChildren(...[view.settings_problem, view.message,
    unfinished > 0 && `아직 덜 받은 정류소가 ${unfinished}곳 있어 값이 바뀔 수 있습니다.${COLLECT_AGAIN}`,
  ].filter(Boolean).map((text) => el("p", { className: "alert" }, text)));
  for (const [name, build] of [["home", homeTab], ["line", lineTab], ["compare", compareTab]]) {
    $(`tab-${name}`).replaceChildren(...(summary ? build() : view.status === "empty" ? [emptyGuide()] : []).flat(Infinity).filter(Boolean));
  }
  if (key) $(`tab-${tab}`).querySelector(`[data-key="${key}"]`)?.focus(); // 다시 그려도 누른 자리를 지킨다
}

/** 주소의 # 뒤가 지금 탭이다. 그래서 뒤로 가기가 그대로 앞 탭으로 돌아간다. */
function route() {
  const name = location.hash.slice(1) || "home";
  if (name === "info") {
    $("info-body").replaceChildren(...infoBody());
    if (!$("info").open) $("info").showModal();
    $("info").scrollTop = 0;
    return;
  }
  if ($("info").open) $("info").close();
  const next = name in TABS ? name : "home";
  if (next !== tab) scrollTo(0, 0);
  tab = next;
  for (const id of Object.keys(TABS)) $(`tab-${id}`).hidden = id !== tab;
  for (const link of $("tabs").children) {
    if (link.hash === `#${tab}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("title").textContent = TABS[tab];
}

function closeInfo() {
  if (history.length > 1) history.back();
  else location.hash = "home";
}

addEventListener("hashchange", route);
$("info-close").addEventListener("click", closeInfo);
$("info").addEventListener("cancel", (event) => { event.preventDefault(); closeInfo(); });
$("info").addEventListener("click", (event) => { if (event.target === $("info")) closeInfo(); }); // 바깥(어두운 곳)을 눌렀을 때
$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  try {
    save(readForm());
  } catch (error) {
    showSaved(error.message, true);
  }
});

// 누른 자리에서 퍼지는 물결
document.addEventListener("pointerdown", (event) => {
  const target = event.target.closest("button, #bar a, #tabs a, summary");
  if (!target || target.disabled) return;
  const box = target.getBoundingClientRect();
  const size = Math.max(box.width, box.height) * 2;
  const wave = el("span", { className: "ripple", style: { width: `${size}px`, height: `${size}px`,
    left: `${event.clientX - box.left - size / 2}px`, top: `${event.clientY - box.top - size / 2}px` } });
  wave.addEventListener("animationend", () => wave.remove());
  target.append(wave);
});

// 앱을 켜 둔 채 날이 바뀌면 「오늘」이 어긋나므로 다시 연다
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && dateText(new Date()) !== dateText(now)) location.reload();
});

loadView().then((data) => { view = data; render(); renderForm(); route(); })
  .catch((error) => $("alerts").replaceChildren(el("p", { className: "alert" }, error.message)));
