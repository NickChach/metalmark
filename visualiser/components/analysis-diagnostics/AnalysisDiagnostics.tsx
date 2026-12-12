import type { GitDiffReport } from "../../../src/analysis/git/git-diff";
import styles from "./analysis-diagnostics.module.css";

interface AnalysisDiagnosticsProps {
	diagnostics: GitDiffReport["diagnostics"];
}

export function AnalysisDiagnostics({ diagnostics }: AnalysisDiagnosticsProps) {
	const groups = [
		{ label: "HEAD", items: diagnostics.baseline },
		{ label: "Working tree", items: diagnostics.head },
	].filter(({ items }) => items.length > 0);
	if (!groups.length) return null;

	return (
		<section className={styles.diagnostics} aria-label="Analysis diagnostics">
			<p role="alert">Analysis may be incomplete. Review the project diagnostics.</p>
			{groups.map(({ label, items }) => (
				<details key={label}>
					<summary>{label} ({items.length})</summary>
					<ul>
						{items.map(({ file, line, column, code, message, severity }) => {
							const location = [file, line, column].filter(Boolean).join(":");
							return (
								<li key={JSON.stringify([location, code, severity, message])}>
									<strong>{severity} {code}</strong> {location && <code>{location} </code>}
									{message}
								</li>
							);
						})}
					</ul>
				</details>
			))}
		</section>
	);
}
