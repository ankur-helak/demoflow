import { Languages } from "lucide-react";
import type { CSSProperties } from "react";
import { useScopedT } from "@/contexts/I18nContext";
import { LOCALIZATION_LANGUAGES, SOURCE_LANGUAGE_CODE } from "@/lib/localization/languages";

export interface OutputLanguageSelectProps {
	value: string;
	onChange: (code: string) => void;
}

/** Editor-header selector for the project-wide output/content language. */
export function OutputLanguageSelect({ value, onChange }: OutputLanguageSelectProps) {
	const t = useScopedT("editor");
	return (
		<div
			className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-white/50 hover:text-white/90 hover:bg-white/[0.08] transition-all duration-150"
			title={t("localization.label")}
		>
			<Languages size={14} />
			<select
				value={value}
				onChange={(e) => onChange(e.target.value)}
				aria-label={t("localization.label")}
				className="bg-transparent text-[11px] font-medium outline-none cursor-pointer appearance-none pr-1"
				style={{ color: "inherit" } as CSSProperties}
			>
				<option value={SOURCE_LANGUAGE_CODE} className="bg-[#09090b] text-white">
					{t("localization.original")}
				</option>
				{LOCALIZATION_LANGUAGES.map((l) => (
					<option key={l.code} value={l.code} className="bg-[#09090b] text-white">
						{l.nativeName}
					</option>
				))}
			</select>
		</div>
	);
}
