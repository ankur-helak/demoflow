import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { LOCALIZATION_LANGUAGES } from "@/lib/localization/languages";
import { OutputLanguageSelect } from "./OutputLanguageSelect";

function renderSelect(value: string, onChange = vi.fn()) {
	render(
		<I18nProvider>
			<OutputLanguageSelect value={value} onChange={onChange} />
		</I18nProvider>,
	);
	return onChange;
}

describe("OutputLanguageSelect", () => {
	it("lists the source option plus every supported language", () => {
		renderSelect("source");
		// 1 "Original" option + 15 languages
		expect(screen.getAllByRole("option")).toHaveLength(LOCALIZATION_LANGUAGES.length + 1);
		expect(screen.getByRole("option", { name: /Original/ })).toBeInTheDocument();
		expect(screen.getByRole("option", { name: "Español" })).toBeInTheDocument();
	});

	it("reports the selected code on change", () => {
		const onChange = renderSelect("source");
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "es" } });
		expect(onChange).toHaveBeenCalledWith("es");
	});
});
