import type { ChangedFile } from "./report";
import styles from "./changed-files.module.css";

interface ChangedFilesProps {
	change: ChangedFile;
	symbolName: string;
	selected: boolean;
	onSelect: () => void;
}

export function ChangedFiles({ change, symbolName, selected, onSelect }: ChangedFilesProps) {
	return (
		<aside className={styles.changes} aria-labelledby="changed-files-title">
			<h2 id="changed-files-title">Changed files <span className={styles.count}>1</span></h2>
			<button
				className={styles.file}
				type="button"
				aria-label={`Focus changed symbol ${symbolName} in ${change.path}`}
				aria-pressed={selected}
				onClick={onSelect}
			>
				<span className={styles.status} aria-hidden="true">M</span>
				<span>{change.path}</span>
				<span className={styles.symbol}>{symbolName}</span>
			</button>
		</aside>
	);
}
