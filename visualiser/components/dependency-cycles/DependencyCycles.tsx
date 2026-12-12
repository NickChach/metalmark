import { useId } from "react";
import type { ImpactView } from "../../report-model/report";
import styles from "./dependency-cycles.module.css";

interface DependencyCyclesProps {
	cycles: NonNullable<ImpactView["cycles"]>;
	symbolName: (id: string) => string;
}

export function DependencyCycles({ cycles, symbolName }: DependencyCyclesProps) {
	const headingId = useId();
	return (
		<section className={styles.cycles} aria-labelledby={headingId}>
			<h2 id={headingId}>Circular dependencies</h2>
			<ul role="list">
				{cycles.map(({ members, kinds, snapshot }) => (
					<li key={JSON.stringify([members, kinds])}>
						<strong>{members.map(symbolName).join(", ")}</strong>
						<span>{kinds.map(kind => kind.toLowerCase().replaceAll("_", " ")).join(", ")}</span>
						{snapshot !== "both" && <span>{snapshot === "baseline" ? "Baseline only" : "Compared snapshot only"}</span>}
					</li>
				))}
			</ul>
		</section>
	);
}
