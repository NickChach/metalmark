import { useEffect, useRef, useState } from "react";
import type { CanvasSize } from "../../report-model/impact-graph-layout";

export function useCanvasViewport(visible: boolean, minWidth: number, selectedId: string) {
	const viewport = useRef<HTMLDivElement>(null);
	const canvas = useRef<HTMLDivElement>(null);
	const [size, setSize] = useState<CanvasSize>();

	useEffect(() => {
		const element = viewport.current;
		if (!visible || !element) return;
		const revealSelection = () => {
			const selected = element.querySelector('button[aria-pressed="true"]');
			const bounds = element.getBoundingClientRect();
			const node = selected?.getBoundingClientRect();
			if (!node) {
				element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
			} else if (node.left < bounds.left || node.right > bounds.right) {
				element.scrollLeft += node.left - bounds.left + (node.width - bounds.width) / 2;
			}
		};
		const observer = new ResizeObserver(revealSelection);
		observer.observe(element);
		return () => observer.disconnect();
	}, [visible, minWidth, selectedId, size?.width]);

	useEffect(() => {
		const element = canvas.current;
		if (!element) return;

		const observer = new ResizeObserver(([entry]) => {
			const { width, height } = entry.contentRect;
			if (width > 0 && height > 0) setSize({ width, height });
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, []);

	return { viewport, canvas, size };
}
