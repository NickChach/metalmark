import type { DiffLine } from "../../report-model/report";
import styles from "./git-diff.module.css";

const diffSign = { context: " ", deletion: "-", addition: "+" };

interface GitDiffProps {
	id: string;
	path: string;
	lines: readonly DiffLine[];
	symbolName: string;
	description?: string;
	hidden: boolean;
}

export function GitDiff({ id, path, lines, symbolName, description, hidden }: GitDiffProps) {
	const titleId = `${id}-title`;

	return (
		<section id={id} className={styles.diff} aria-labelledby={titleId} hidden={hidden}>
			<h2 id={titleId}>{path}</h2>
			{description && <p>{description}</p>}

			<pre aria-label={`Git diff for ${symbolName}`}>
				<code>
					{lines.map(({ kind, line, text }) => (
						<span key={`${kind}:${line}`} className={styles[kind]}>
							<span className={styles.lineNumber}>{line}</span>
							<span>{diffSign[kind]}</span>
							<span>{text}</span>
							{"\n"}
						</span>
					))}
				</code>
			</pre>
		</section>
	);
}
