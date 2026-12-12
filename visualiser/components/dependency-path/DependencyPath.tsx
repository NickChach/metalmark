import { useId } from "react";
import type { DependencyPathStep } from "../../report-model/path-steps";
import styles from "./dependency-path.module.css";

interface DependencyPathProps {
	symbolName: string;
	steps: readonly DependencyPathStep[];
	baseline?: boolean;
	description: string;
	onExplore?: () => void;
	children?: React.ReactNode;
}

export function DependencyPath({ symbolName, steps, baseline, description, onExplore, children }: DependencyPathProps) {
	const titleId = useId();

	return (
		<aside className={styles.inspector} aria-labelledby={titleId}>
			<h2 id={titleId}>Dependency path</h2>

			<div className={styles.detail} aria-live="polite">
				<h3>{symbolName}</h3>
				<p>{description}</p>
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
										<span
											key={`${file}:${line}:${column}:${index}`}
											title={column === undefined ? undefined : `Column ${column}`}
										>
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
