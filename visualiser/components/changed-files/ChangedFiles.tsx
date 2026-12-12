import { useId } from "react";
import styles from "./changed-files.module.css";

interface ChangedFileEntry {
	path: string;
	status: string;
	symbolId: string;
	symbolName: string;
}

interface ChangedFilesProps {
	files: readonly ChangedFileEntry[];
	selectedId?: string;
	onSelect: (id: string) => void;
}

export function ChangedFiles({ files, selectedId, onSelect }: ChangedFilesProps) {
	const titleId = useId();
	const fileCount = new Set(files.map(({ path }) => path)).size;

	return (
		<aside className={styles.changes} aria-labelledby={titleId}>
			<h2 id={titleId}>Changed files <span className={styles.count}>{fileCount}</span></h2>
			<ul className={styles.list} role="list">
				{files.map(({ path, status, symbolId, symbolName }) => (
					<li key={symbolId}>
						<button
							className={styles.file}
							type="button"
							aria-label={`Focus changed symbol ${symbolName} in ${path}`}
							aria-pressed={selectedId === symbolId}
							onClick={() => onSelect(symbolId)}
						>
							<span className={styles.status} aria-hidden="true">{status}</span>
							<span>{path}</span>
							<span className={styles.symbol}>{symbolName}</span>
						</button>
					</li>
				))}
			</ul>
		</aside>
	);
}
