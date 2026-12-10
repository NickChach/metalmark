import { useId } from "react";
import styles from "./dependency-path.module.css";

export interface DependencyPathStep {
	symbolId: string;
	symbolName: string;
	description: string;
	locations: readonly { file: string; line: number; column?: number }[];
	changed?: boolean;
}

interface DependencyPathProps {
	symbolName: string;
	distance: number;
	steps: readonly DependencyPathStep[];
}

export function DependencyPath({ symbolName, distance, steps }: DependencyPathProps) {
	const titleId = useId();
	const dependent = distance === 1 ? "Direct dependent / 1 hop" : `Transitive dependent / ${distance} hops`;

	return (
		<aside className={styles.inspector} aria-labelledby={titleId}>
			<h2 id={titleId}>Dependency path</h2>

			<div className={styles.detail} aria-live="polite">
				<h3>{symbolName}</h3>
				<p>{distance === 0 ? "Changed symbol" : dependent}</p>

				<ol className={styles.path} role="list">
					{steps.map(({ symbolId, symbolName, description, locations, changed }) => (
						<li key={symbolId} data-changed={changed}>
							<strong>{symbolName}</strong>
							<span>{description}</span>
							{locations.map(({ file, line, column }) => (
								<span key={`${file}:${line}:${column}`}>{file}:{line}</span>
							))}
						</li>
					))}
				</ol>
			</div>
		</aside>
	);
}
