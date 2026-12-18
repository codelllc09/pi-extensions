/** Search speech models with the same selection and save bindings as Pi's /model. */
import { DynamicBorder, getSelectListTheme, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, SelectList, truncateToWidth, type SelectItem } from "@earendil-works/pi-tui";
import { catalog, profile, type Provider } from "./catalog.ts";
import { localName, type Config } from "./config.ts";
import { keyVariable, selectService } from "./providers.ts";
import { piKeyStatus } from "./pi-key.ts";
import { readSettings, type Settings, type Selection } from "./settings.ts";

interface Choice extends SelectItem {
	selection: Selection;
	preferred: boolean;
}

interface Pick {
	item: Choice;
	save: boolean;
}

export async function chooseAsr(ctx: ExtensionContext, current: Config, args: string): Promise<Pick | undefined> {
	const { ui, modelRegistry } = ctx;
	const settings = readSettings();
	const custom = !!process.env.PI_AUDIO_INPUT_COMMAND?.trim();
	const items = choices(settings, current, custom, (id, baseUrl) => piKeyStatus(modelRegistry, id, baseUrl));
	const query = args.trim();
	const exact = exactChoice(items, query);
	if (exact) return { item: exact, save: false };

	return ui.custom<Pick | undefined>((tui, theme, keys, done) => {
		const input = new Input({ placeholder: "Search speech models or providers" });
		input.setValue(query);
		const border = new DynamicBorder();
		const hints = [
			[keys.getKeys("tui.select.confirm")[0], "select"],
			...(!custom ? [[keys.getKeys("app.models.save")[0], "set default"]] : []),
			[keys.getKeys("tui.select.cancel")[0], "cancel"],
		].filter(([key]) => key).map(([key, label]) => key + " " + label).join(" · ");
		let list = filter();
		function filter() {
			const text = input.getValue();
			const results = search(items, text);
			const list = new SelectList(results, 10, getSelectListTheme(), { maxPrimaryColumnWidth: 36 });
			if (!text) list.setSelectedIndex(results.findIndex(item => item.value === currentId(current)));
			list.onSelect = item => done({ item: item as Choice, save: false });
			list.onCancel = () => done(undefined);
			return list;
		}
		return {
			capturesViewportInput: true,
			get focused() { return input.focused; },
			set focused(value: boolean) { input.focused = value; },
			invalidate() { input.invalidate(); list.invalidate(); },
			render(width: number) {
				const line = border.render(width);
				const title = theme.fg("accent", "  Speech recognition") + theme.fg("dim", "   ✓ current · ★ default");
				return [
					...line, truncateToWidth(title, width), "", ...input.render(width), "",
					...(list.getSelectedItem() ? list.render(width) : [truncateToWidth(theme.fg("muted", "  No matching speech models"), width)]),
					"", truncateToWidth(theme.fg("dim", "  " + hints), width), ...line,
				];
			},
			handleInput(data: string) {
				if (!custom && keys.matches(data, "app.models.save")) {
					const item = list.getSelectedItem();
					if (item) done({ item: item as Choice, save: true });
					return;
				}
				if (keys.matches(data, "tui.select.up") || keys.matches(data, "tui.select.down") ||
					keys.matches(data, "tui.select.pageUp") || keys.matches(data, "tui.select.pageDown") ||
					keys.matches(data, "tui.select.confirm") || keys.matches(data, "tui.select.cancel")) {
					list.handleInput(data);
					return;
				}
				const previous = input.getValue();
				input.handleInput(data);
				if (input.getValue() !== previous) list = filter();
				tui.requestRender();
			},
			handleMouse(event) {
				if (event.y === 3) return input.handleMouse({ ...event, y: 0 });
				if (event.y >= 5) return list.handleMouse({ ...event, y: event.y - 5 });
			},
		};
	});
}

export function choices(settings: Settings, current: Config, custom: boolean,
	auth: (id: string, baseUrl?: string) => ReturnType<typeof piKeyStatus>) {
	const active = currentId(current);
	const saved = settings.provider ? selectService(settings.provider, settings.providers, settings.model).service : undefined;
	const defaultId = saved ? key(saved.id!, saved.model) : custom ? "custom" : "local";
	const result: Choice[] = [];
	function add(value: string, name: string, description: string, selection: Selection, preferred = true) {
		const flags = (active === value ? "✓" : "") + (defaultId === value ? "★" : "");
		result.push({ value, label: (flags ? flags + " " : "") + name, description, selection, preferred });
	}
	add("local", "local", "Offline · " + localName, {});
	if (custom) add("custom", "custom", "PI_AUDIO_INPUT_COMMAND", {});
	const ids = new Set([...Object.keys(catalog), ...Object.keys(settings.providers ?? {})]);
	for (const id of ids) {
		const def = settings.providers?.[id];
		const entries = def?.models ?? [id === settings.provider && settings.model ? { id: settings.model } : undefined];
		const share = !def?.apiKey && (def?.baseUrl || (id !== "stepfun" && profile(id as Provider).api));
		const status = share ? auth(id, def?.baseUrl) : undefined;
		const env = share && !def?.baseUrl && Object.hasOwn(process.env, keyVariable(id as Provider));
		const hint = status === "key" ? "Pi API key · " : env ? "Env API key · " : share ? "API key required · " : "";
		for (const entry of entries) {
			const { service, label } = selectService(id, settings.providers, entry?.id);
			const description = "Online · " + hint + label;
			add(key(id, service.model), id, description, { provider: id, model: service.model },
				status === "key" || !!env || settings.provider === id || !!def?.apiKey && !def.apiKey.includes("$"));
		}
	}
	return result.sort((a, b) => Number(b.preferred) - Number(a.preferred));
}

export function search(items: Choice[], text: string) {
	return fuzzyFilter(items, text, item => item.value + " " + item.description, item => item.preferred ? 0 : 30);
}

function key(id: string, model?: string) {
	return model ? id + "/" + model : id;
}

function currentId(config: Config) {
	const { backend } = config;
	if (Array.isArray(backend)) return backend.length === 1 ? "custom" : "local";
	return key(backend.id ?? backend.provider, backend.model);
}

export function exactChoice(items: Choice[], query: string) {
	if (!query) return undefined;
	const exact = items.find(item => item.value === query);
	if (exact) return exact;
	const matches = items.filter(({ selection }) => selection.provider === query || selection.model === query);
	if (matches.length !== 1) return;
	const match = matches[0];
	// A bare ID like "minimax" can be the unconfigured sibling of "minimax-cn".
	if (!match.preferred && match.selection.provider === query &&
		items.some(item => item.preferred && item.selection.provider?.startsWith(query + "-"))) return;
	return match;
}
