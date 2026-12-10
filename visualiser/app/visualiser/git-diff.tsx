import type { ChangedFile } from "./report";
import styles from "./git-diff.module.css";

const diffSign = { context: " ", deletion: "-", addition: "+" };

interface GitDiffProps {
	change: ChangedFile;
	symbolName: string;
	hidden: boolean;
}

export function GitDiff({ change, symbolName, hidden }: GitDiffProps) {
	return (
		<section id="git-diff" className={styles.diff} aria-labelledby="diff-title" hidden={hidden}>
			<h2 id="diff-title">{change.path}</h2>
			<p>{symbolName} signature and implementation</p>

			<pre aria-label={`Git diff for ${symbolName}`}>
				<code>
					{change.diff.map(({ kind, line, text }) => (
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
