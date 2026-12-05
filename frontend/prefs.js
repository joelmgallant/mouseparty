// Built from web/window/prefs.ts by `npm run build` (vite.config.ts): change it there.
import { askFrom, close, onMac } from "./party.js";
const App = () => window.go.main.App;
function el(tag, props = {}, ...kids) {
	const e = Object.assign(document.createElement(tag), props);
	e.append(...kids);
	return e;
}
const sheet = document.getElementById("sheet");
const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const ICONS = {
	settings: "<path d=\"M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915\"/><circle cx=\"12\" cy=\"12\" r=\"3\"/>",
	gauge: "<path d=\"m12 14 4-4\"/><path d=\"M3.34 19a10 10 0 1 1 17.32 0\"/>",
	wifi: "<path d=\"M12 20h.01\"/><path d=\"M2 8.82a15 15 0 0 1 20 0\"/><path d=\"M5 12.859a10 10 0 0 1 14 0\"/><path d=\"M8.5 16.429a5 5 0 0 1 7 0\"/>",
	download: "<path d=\"M12 15V3\"/><path d=\"M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4\"/><path d=\"m7 10 5 5 5-5\"/>",
	key: "<path d=\"M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z\"/><circle cx=\"16.5\" cy=\"7.5\" r=\".5\" fill=\"currentColor\"/>",
	lock: "<rect width=\"18\" height=\"11\" x=\"3\" y=\"11\" rx=\"2\" ry=\"2\"/><path d=\"M7 11V7a5 5 0 0 1 10 0v4\"/>"
};
const BITRATES = [
	[800, "Low: 800 kbit/s"],
	[1500, "Standard: 1.5 Mbit/s"],
	[2500, "High: 2.5 Mbit/s"],
	[4e3, "Very high: 4 Mbit/s"],
	[6e3, "Best: 6 Mbit/s"]
];
const PRESETS = [
	["ultrafast", "Least"],
	["superfast", "Less"],
	["veryfast", "Standard"],
	["faster", "More"],
	["fast", "Much more"],
	["medium", "Most"]
];
let current = "general";
let prefs;
const row = (label, control, note) => el("div", { className: "pref-row" }, el("div", {
	className: "pref-label",
	textContent: label
}), el("div", { className: "pref-control" }, ...Array.isArray(control) ? control : [control], ...note ? [el("p", {
	className: "pref-note",
	textContent: note
})] : []));
const status = () => sheet.querySelector(".pref-status");
async function change(edit, redraw = false) {
	const next = { ...prefs };
	edit(next);
	const why = await App().SetPrefs(next);
	if (why) {
		status().textContent = why;
		prefs = await App().Prefs();
		draw();
		status().textContent = why;
	} else {
		prefs = next;
		status().textContent = "";
		if (redraw) draw();
	}
}
function number(value, min, max, step, set, unit) {
	const input = el("input", {
		type: "number",
		min: String(min),
		max: String(max),
		step: String(step),
		value: String(value),
		className: "pref-number"
	});
	input.onchange = () => {
		const n = Number(input.value);
		if (input.value.trim() === "" || !Number.isFinite(n)) return void (input.value = String(value));
		change((p) => set(p, n));
	};
	return el("span", { className: "pref-inline" }, input, el("span", { textContent: unit }));
}
function select(options, value, set) {
	const s = el("select", { className: "pref-select" });
	for (const [v, label] of options) s.append(el("option", {
		value: v,
		textContent: label
	}));
	if (!options.some(([v]) => v === value)) s.append(el("option", {
		value,
		textContent: value
	}));
	s.value = value;
	s.onchange = () => void change((p) => set(p, s.value), true);
	return s;
}
function checkbox(label, checked, set) {
	const box = el("input", {
		type: "checkbox",
		checked
	});
	box.onchange = () => void change((p) => set(p, box.checked));
	return el("label", { className: "pref-check" }, box, el("span", { textContent: label }));
}
const button = (label, onclick, extra = "") => el("button", {
	type: "button",
	className: `pref-button ${extra}`,
	textContent: label,
	onclick
});
const mbit = (kbps) => kbps >= 1e3 ? `${+(kbps / 1e3).toFixed(1)} Mbit/s` : `${kbps} kbit/s`;
const TABS = [
	{
		id: "general",
		label: "General",
		icon: "settings",
		draw: (p) => [
			row("Countdown", number(p.countdown, 0, 600, 1, (q, n) => q.countdown = n, "seconds"), "A pause before each movie, so everyone is ready."),
			row("Skip", number(p.skip, 0, 600, 1, (q, n) => q.skip = n, "minutes of the first movie"), "To start partway in."),
			row("Notifications", checkbox("A friend arrives or a download finishes", p.notify, (q, on) => q.notify = on)),
			...updates(p)
		]
	},
	{
		id: "streaming",
		label: "Streaming",
		icon: "gauge",
		draw: (p) => [
			row("Bandwidth", select(BITRATES.map(([k, label]) => [String(k), label]), String(p.bitrate), (q, v) => q.bitrate = Number(v)), `Lower this if the video stutters. 4 friends need ${mbit((p.bitrate + 128) * 4)} of upload.`),
			row("Encoding effort", select(PRESETS, p.preset, (q, v) => q.preset = v), `More looks sharper. Lower this if your ${onMac() ? "Mac" : "computer"} runs hot.`),
			sound(p)
		]
	},
	{
		id: "network",
		label: "Network",
		icon: "wifi",
		draw: (p) => [
			row("Guests", number(p.maxViewers, 0, 1e3, 1, (q, n) => q.maxViewers = n, "at most"), "Anyone after that is asked to try again later. 0 means no limit."),
			row("Router", checkbox("Let video go straight to friends", p.openRouterPorts, (q, on) => q.openRouterPorts = on), "Smoother video. Your router opens a door while the party is on and closes it after. Safe to leave on."),
			row("Other apps", checkbox(`Let other apps on this ${onMac() ? "Mac" : "computer"} control playback`, p.control, (q, on) => q.control = on), `A program on this ${onMac() ? "Mac" : "computer"} can play a file and stop. Nothing outside it can.`)
		]
	},
	{
		id: "downloads",
		label: "Downloads",
		icon: "download",
		draw: (p) => [row("Keep up to", number(p.cacheGB, 0, 1e5, 1, (q, n) => q.cacheGB = n, "GB of downloads"), "When it fills up, the oldest downloads are deleted."), row("Downloaded now", [el("span", { textContent: p.cache || "Nothing" }), ...p.cache ? [button("Clear Download Cache…", () => askFrom("clear", () => void openPrefs("downloads")))] : []])]
	},
	{
		id: "accounts",
		label: "Accounts",
		icon: "key",
		draw: (p) => [accounts(p)]
	},
	{
		id: "security",
		label: "Security",
		icon: "lock",
		draw: (p) => {
			const again = () => void openPrefs("security");
			return [
				row("Party file", p.sealed ? [
					el("span", { textContent: "Encrypted" }),
					button("Change Passcode…", () => askFrom("change", again)),
					button("Stop Using Encryption…", () => askFrom("off", again))
				] : [el("span", { textContent: "Not encrypted" }), button("Use Encryption…", () => askFrom("on", again))], "Locks your list and settings with a passcode."),
				row("As text", button("Edit as Text…", () => askFrom("settings", again)), "Every setting, for people who like to edit them by hand."),
				row("Sandbox", el("span", {
					className: "pref-note",
					textContent: p.sandbox
				}))
			];
		}
	}
];
const SOUND_MOST = 3;
const soundText = (s) => s === 0 ? "0 s" : `${Math.abs(s).toFixed(2)} s ${s > 0 ? "later" : "earlier"}`;
function sound(p) {
	if (!p.soundFor) return row("Sound sync", el("span", {
		className: "pref-note",
		textContent: "Play a movie to use this."
	}));
	const slider = el("input", {
		type: "range",
		min: String(-3),
		max: String(SOUND_MOST),
		step: "0.05",
		value: String(p.sound),
		className: "pref-range"
	});
	slider.setAttribute("aria-label", `Sound sync for ${p.soundFor}`);
	const shown = el("span", {
		className: "pref-sound",
		textContent: soundText(p.sound)
	});
	const set = async (s) => {
		slider.value = String(s);
		shown.textContent = soundText(s);
		const why = await App().SetSound(s);
		status().textContent = why;
		prefs = await App().Prefs();
		if (why) draw();
	};
	slider.oninput = () => void (shown.textContent = soundText(Number(slider.value)));
	slider.onchange = () => void set(Number(slider.value));
	return row("Sound sync", [el("span", { className: "pref-inline" }, el("span", { textContent: "Earlier" }), slider, el("span", { textContent: "Later" })), el("span", { className: "pref-inline" }, shown, button("Reset", () => void set(0), "quiet-button"))], "Moves the sound for everyone.");
}
function updates(p) {
	const u = p.update;
	const status = el("p", {
		className: "pref-note pref-update",
		textContent: u.text
	});
	const controls = [checkbox("Check automatically", p.checkUpdates, (q, on) => q.checkUpdates = on)];
	if (!u.manual) controls.push(checkbox("Install automatically", p.installUpdates, (q, on) => q.installUpdates = on));
	const buttons = [button("Check Now", () => void App().CheckForUpdates().then(follow))];
	const page = u.page;
	if (page) buttons.push(button("Release Page", () => window.runtime.BrowserOpenURL(page)));
	controls.push(el("span", { className: "pref-inline" }, ...buttons));
	if (u.ready) controls.push(button("Restart to Update", () => void App().RestartToUpdate(), "go-button"));
	controls.push(status);
	if (u.busy) follow();
	return [row("Version", el("span", { textContent: u.version === "dev" ? "Development build" : u.version })), row("Updates", controls)];
}
let following = 0;
function follow() {
	clearTimeout(following);
	following = window.setTimeout(async () => {
		if (current !== "general" || sheet.hidden || !sheet.querySelector(".prefs")) return;
		prefs = await App().Prefs();
		draw();
	}, 700);
}
function accounts(p) {
	const box = el("div", { className: "pref-accounts" });
	const list = el("div", { className: "pref-list" });
	if (!p.accounts.length) list.append(el("p", {
		className: "pref-note",
		textContent: "No saved logins."
	}));
	for (const a of p.accounts) {
		const remove = button("Remove", async () => {
			const why = await App().RemoveAccount(a.site);
			if (why) return void (status().textContent = why);
			await openPrefs("accounts");
		}, "quiet-button");
		remove.setAttribute("aria-label", `Remove the login for ${a.site}`);
		list.append(el("div", { className: "pref-account" }, el("span", {
			className: "pref-site",
			textContent: a.site
		}), el("span", {
			className: "pref-user",
			textContent: a.user
		}), remove));
	}
	const site = el("input", {
		type: "text",
		placeholder: "Site",
		spellcheck: false,
		autocomplete: "off",
		name: "site"
	});
	const user = el("input", {
		type: "text",
		placeholder: "Username",
		spellcheck: false,
		autocomplete: "off",
		name: "user"
	});
	const pass = el("input", {
		type: "password",
		placeholder: "Password",
		autocomplete: "off",
		name: "pass"
	});
	const add = el("form", { className: "pref-add" }, site, user, pass, el("button", {
		type: "submit",
		className: "pref-button",
		textContent: "Save"
	}));
	add.onsubmit = async (e) => {
		e.preventDefault();
		const why = await App().SaveAccount(site.value, user.value, pass.value);
		if (why) return void (status().textContent = why);
		await openPrefs("accounts");
	};
	box.append(list, el("p", {
		className: "pref-subhead",
		textContent: "Add a login"
	}), add, el("p", {
		className: "pref-note",
		textContent: "For download sites that need a password."
	}));
	return box;
}
let watching = 0;
function watchPlaying() {
	clearTimeout(watching);
	watching = window.setTimeout(async () => {
		if (current !== "streaming" || sheet.hidden || !sheet.querySelector(".prefs")) return;
		const now = await App().Prefs();
		if (now.soundFor !== prefs.soundFor && !sheet.querySelector(".pref-range:active")) {
			prefs = now;
			draw();
		} else watchPlaying();
	}, 1e3);
}
function draw() {
	const tab = TABS.find((t) => t.id === current) ?? TABS[0];
	if (tab.id === "streaming") watchPlaying();
	const bar = el("nav", { className: "pref-tabs" });
	for (const t of TABS) {
		const b = el("button", {
			type: "button",
			className: "pref-tab" + (t.id === tab.id ? " on" : "")
		});
		b.innerHTML = svg(ICONS[t.icon]);
		b.append(el("span", { textContent: t.label }));
		b.setAttribute("aria-pressed", String(t.id === tab.id));
		b.dataset.tab = t.id;
		b.onclick = () => {
			current = t.id;
			draw();
		};
		bar.append(b);
	}
	const done = el("button", {
		type: "button",
		className: "pref-done",
		textContent: "Done",
		onclick: () => close()
	});
	const box = el("div", {
		className: "prefs",
		role: "dialog"
	}, el("div", { className: "pref-head" }, el("h1", { textContent: tab.label }), done), bar, el("div", { className: "pref-body" }, ...tab.draw(prefs)), el("p", { className: "pref-status sheet-error" }));
	box.addEventListener("keydown", (e) => {
		if (e.key === "Escape") close();
	});
	sheet.textContent = "";
	sheet.append(box);
	sheet.hidden = false;
	bar.querySelector(".pref-tab.on").focus();
}
async function openPrefs(tab) {
	if (tab) current = tab;
	prefs = await App().Prefs();
	draw();
}
export { openPrefs };
