import { BaseEdge } from "@xyflow/react";
import type { Edge, EdgeProps } from "@xyflow/react";
import styles from "./dependency-arrow.module.css";

export type DependencyWire = Edge<{ inPath: boolean }, "dependency">;

export function DependencyArrow({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<DependencyWire>) {
	const offset = sourceY <= targetY ? -5 : 5;
	const tipY = targetY + offset;
	const bendY = sourceY === targetY ? sourceY - 18 : (sourceY + tipY) / 2;
	const line = sourceX === targetX && sourceY === targetY
		? `M ${sourceX} ${sourceY} c 36 -22 -12 -30 0 -5`
		: `M ${sourceX} ${sourceY} V ${bendY} H ${targetX} V ${tipY}`;
	const arrow = `M ${targetX - 4} ${tipY + offset} L ${targetX} ${tipY} L ${targetX + 4} ${tipY + offset}`;

	return (
		<BaseEdge
			id={id}
			path={`${line} ${arrow}`}
			interactionWidth={0}
			className={data?.inPath ? styles.trace : styles.wire}
		/>
	);
}
