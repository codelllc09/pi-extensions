/** Search speech models with the same selection and save bindings as Pi's /model. */
import { DynamicBorder, getSelectListTheme, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, SelectList, truncateToWidth, type SelectItem } from "@earendil-works/pi-tui";
import { catalog } from "../config/catalog.ts";
import type { Config } from "../config/config.ts";
import { defaultLocal, installHint, localModels } from "../config/local.ts";
import { selectService } from "../config/providers.ts";
import { credentialStatus, piKeyStatus } from "../config/pi-key.ts";
import { readSettings, resolveSelection, type Settings, type Selection } from "../config/settings.ts";

interface Choice extends SelectItem {
	selection: Selection;
	configured?: boolean;
	preferred: boolean;
}

interface AsrPick {
	item: Choice;
	save: boolean;
}

export async function chooseAsr(ctx: ExtensionContext, current: Config, args: string): Promise<AsrPick | undefined> {
	const { ui, modelRegistry } = ctx;
	const settings = readSettings();
	const custom = !!process.env.PI_AUDIO_INPUT_COMMAND?.trim();
	const items = choices(settings, current, custom, (id, baseUrl) => piKeyStatus(modelRegistry, id, baseUrl));
	const query = args.trim();
	const exact = exactChoice(items, query);
	if (exact?.configured === false) {
		ui.notify(`Missing ASR credentials for ${exact.selection.provider}.`, "warning");
		return;
	}
	if (exact) return { item: exact, save: false };

	return ui.custom<AsrPick | undefined>((tui, theme, keys, done) => {
		const input = new Input({ placeholder: "Search speech models or providers" });
		input.setValue(query);
		const border = new DynamicBorder();
		const hints = [
			[keys.getKeys("tui.select.confirm")[0], "select"],
			...(!custom ? [[keys.getKeys("app.models.save")[0], "set default"]] : []),
			[keys.getKeys("tui.select.cancel")[0], "cancel"],
		].filter(([key]) => key).map(([key, label]) => key + " " + label).join(" · ");
		let rejected = false;
		let list = filter();
		function confirm(item: SelectItem | null, save: boolean) {
			if (!item) return;
			if ((item as Choice).configured !== false) return done({ item: item as Choice, save });
			// Pi calls onSelect for a left click or the configured confirm key, never for navigation.
			if (!save) {
				rejected = true;
				tui.requestRender();
			}
		}
		function filter() {
			rejected = false;
			const text = input.getValue();
			const results = search(items, text).map(item => colorChoice(item, theme));
			const style = getSelectListTheme();
			const list = new SelectList(results, 10, {
				...style,
				// Pi includes the arrow in selectedText for both wide and narrow rows.
				selectedText: row => rejected && row.startsWith("→")
					? theme.fg("error", "✗") + style.selectedText(row.slice(1))
					: style.selectedText(row),
			}, { maxPrimaryColumnWidth: 36 });
			if (!text) list.setSelectedIndex(results.findIndex(item => item.value === currentId(current)));
			list.onSelectionChange = () => { rejected = false; };
			list.onSelect = item => confirm(item, false);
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
				const title = theme.fg("accent", "  Speech recognition") + theme.fg("dim", "   ✓ current · ★ default") +
					theme.fg("success", "   ● configured") + theme.fg("error", "  ● missing");
				return [
					...line, truncateToWidth(title, width), "", ...input.render(width), "",
					...(list.getSelectedItem() ? list.render(width) : [truncateToWidth(theme.fg("muted", "  No matching speech models"), width)]),
					"", truncateToWidth(theme.fg("dim", "  " + hints), width), ...line,
				];
			},
			handleInput(data: string) {
				if (!custom && keys.matches(data, "app.models.save")) {
					confirm(list.getSelectedItem(), true);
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
				if (event.y < 5) return;
				return list.handleMouse({ ...event, y: event.y - 5 });
			},
		};
	});
}

// Color display text only. Search, selection IDs and saved settings stay plain.
export function colorChoice(item: Choice, theme: Pick<Theme, "fg">) {
	if (item.configured === undefined) return item;
	const color = item.configured ? "success" : "error";
	const { model } = item.selection;
	const description = item.description ?? "";
	return {
		...item, label: theme.fg(color, item.label),
		description: model ? description.slice(0, -model.length) + theme.fg(color, model) : description,
	};
}

export function choices(settings: Settings, current: Config, custom: boolean,
	auth: (id: string, baseUrl?: string) => ReturnType<typeof piKeyStatus>) {
	const active = currentId(current);
	const { service, localModel } = resolveSelection(settings, settings.providers);
	const defaultId = service ? key(service.id!, service.model) : custom ? "custom" : key("local", localModel);
	const result: Choice[] = [];
	function add(value: string, name: string, description: string, selection: Selection, configured?: boolean) {
		const flags = (active === value ? "✓" : "") + (defaultId === value ? "★" : "");
		const preferred = configured !== false || settings.provider === selection.provider;
		result.push({ value, label: (flags ? flags + " " : "") + name, description, selection, configured, preferred });
	}
	for (const { id, label } of localModels) {
		const value = key("local", id);
		const hint = installHint(id);
		const description = "Offline · " + (hint ?? label);
		add(value, value, description, id === defaultLocal ? {} : { provider: "local", model: id });
	}
	if (custom) add("custom", "custom", "PI_AUDIO_INPUT_COMMAND", {});
	const ids = new Set([...Object.keys(catalog), ...Object.keys(settings.providers ?? {})]);
	for (const id of ids) {
		const def = settings.providers?.[id];
		const entries = def?.models ?? [id === settings.provider && settings.model ? { id: settings.model } : undefined];
		for (const entry of entries) {
			const { service, label } = selectService(id, settings.providers, entry?.id);
			const { configured, hint } = credentialStatus(service, auth);
			const description = "Online · " + hint + " · " + label;
			add(key(id, service.model), id, description, { provider: id, model: service.model }, configured);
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
	if (Array.isArray(backend)) return config.localModel ? key("local", config.localModel) : "custom";
	return key(backend.id ?? backend.provider, backend.model);
}

export function exactChoice(items: Choice[], query: string) {
	if (!query) return undefined;
	if (query === "local" || query === defaultLocal) query = key("local", defaultLocal);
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
