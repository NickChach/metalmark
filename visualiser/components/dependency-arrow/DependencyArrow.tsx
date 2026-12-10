import { BaseEdge } from "@xyflow/react";
import type { Edge, EdgeProps } from "@xyflow/react";
import styles from "./dependency-arrow.module.css";

export type DependencyWire = Edge<{ inPath: boolean }, "dependency">;

export function DependencyArrow({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<DependencyWire>) {
	const tipY = targetY + 5;
	const bendY = (sourceY + tipY) / 2;
	const line = `M ${sourceX} ${sourceY} V ${bendY} H ${targetX} V ${tipY}`;
	const arrow = `M ${targetX - 4} ${tipY + 5} L ${targetX} ${tipY} L ${targetX + 4} ${tipY + 5}`;

	return (
		<BaseEdge
			id={id}
			path={`${line} ${arrow}`}
			interactionWidth={0}
			className={data?.inPath ? styles.trace : styles.wire}
		/>
	);
}
