import type { ChangedFile, ReportDependent } from "./report";
import styles from "./dependency-path.module.css";

interface DependencyPathProps {
	selectedId: string;
	dependent: ReportDependent | undefined;
	change: ChangedFile;
	names: ReadonlyMap<string, string>;
}

export function DependencyPath({ selectedId, dependent, change, names }: DependencyPathProps) {
	const distance = dependent?.distance ?? 0;
	const description = distance === 1 ? "Direct dependent" : "Transitive dependent";

	return (
		<aside className={styles.inspector} aria-labelledby="dependency-path-title">
			<h2 id="dependency-path-title">Dependency path</h2>

			<div className={styles.detail} aria-live="polite">
				<h3>{names.get(selectedId) ?? selectedId}</h3>
				<p>
					{distance === 0
						? "Changed symbol"
						: `${description} / ${distance} ${distance === 1 ? "hop" : "hops"}`}
				</p>

				<ol className={styles.path}>
					{dependent?.path.map(({ from, to, kind, evidence }) => (
						<li key={from}>
							<strong>{names.get(from) ?? from}</strong>
							<span>{kind === "CALLS" ? "Calls" : "Depends on"} {names.get(to) ?? to} at</span>
							{evidence.map(({ file, line, column }) => (
								<span key={`${file}:${line}:${column}`}>{file}:{line}</span>
							))}
						</li>
					))}
					<li className={styles.changed}>
						<strong>{names.get(change.symbolId) ?? change.symbolId}</strong>
						<span>Changed declaration</span>
						<span>{change.path}:{change.line}</span>
					</li>
				</ol>
			</div>
		</aside>
	);
}
