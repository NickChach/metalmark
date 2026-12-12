import { useId } from "react";
import styles from "./dependency-path.module.css";

export interface DependencyPathStep {
	symbolId: string;
	symbolName: string;
	evidence: readonly {
		description: string;
		locations: readonly { file: string; line: number; column?: number }[];
	}[];
	changed?: boolean;
}

interface DependencyPathProps {
	symbolName: string;
	distance: number;
	steps: readonly DependencyPathStep[];
	baseline?: boolean;
	description?: string;
	onExplore?: () => void;
	children?: React.ReactNode;
}

export function DependencyPath({ symbolName, distance, steps, baseline, description, onExplore, children }: DependencyPathProps) {
	const titleId = useId();
	const dependent = distance === 1 ? "Direct dependent / 1 hop" : `Transitive dependent / ${distance} hops`;

	return (
		<aside className={styles.inspector} aria-labelledby={titleId}>
			<h2 id={titleId}>Dependency path</h2>

			<div className={styles.detail} aria-live="polite">
				<h3>{symbolName}</h3>
				<p>{description ?? (distance === 0 ? "Changed symbol" : dependent)}</p>
				{baseline && <p>Evidence from baseline</p>}
				{children}
				{onExplore && <button type="button" onClick={onExplore}>Explore {symbolName}</button>}

				{!!steps.length && <ol className={styles.path} role="list">
					{steps.map(({ symbolId, symbolName, evidence, changed }) => (
						<li key={symbolId} data-changed={changed}>
							<strong>{symbolName}</strong>
							{evidence.map(({ description, locations }) => (
								<div className={styles.evidence} key={description}>
									<span>{description}</span>
									{locations.map(({ file, line, column }, index) => (
									<span key={`${file}:${line}:${column}:${index}`} title={column === undefined ? undefined : `Column ${column}`}>
										{file}:{line}
									</span>
									))}
								</div>
							))}
						</li>
					))}
				</ol>}
			</div>
		</aside>
	);
}
