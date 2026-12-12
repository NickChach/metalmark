export interface ImpactSymbol {
	id: string;
	name: string;
	distance: number;
	label: string;
	changed: boolean;
	status?: string;
	title?: string;
}

export type ImpactRows = ReadonlyMap<number, readonly ImpactSymbol[]>;

export interface CanvasSize {
	width: number;
	height: number;
}

const nodeHeight = 64;
const minimumNodeWidth = 156;
const columnGap = 8;
const horizontalPadding = 24;
const rowPadding = 24;
const minimumRowSpacing = 112;
const maximumRowSpacing = 142;

export function minimumCanvasHeight(maxDistance: number) {
	return 2 * rowPadding + nodeHeight + maxDistance * minimumRowSpacing;
}

function columnCount(rows: ImpactRows) {
	return Math.max(1, ...Array.from(rows.values(), (row) => row.length));
}

export function minimumCanvasWidth(rows: ImpactRows) {
	return horizontalPadding + columnCount(rows) * (minimumNodeWidth + columnGap);
}

export function layoutImpactSymbols(rows: ImpactRows, { width, height }: CanvasSize) {
	const maxDistance = Math.max(0, ...rows.keys());
	const columns = columnCount(rows);
	const minimumWidth = minimumCanvasWidth(rows);
	const canvasWidth = Math.max(width, minimumWidth);
	const paddedWidth = Math.max(minimumWidth - horizontalPadding, Math.min(canvasWidth - horizontalPadding, 710));
	const columnWidth = paddedWidth / columns;
	const nodeWidth = Math.min(columnWidth - columnGap, 190);
	const rowSpacing = Math.min((height - nodeHeight) / (maxDistance + 1), maximumRowSpacing);
	const top = (height - nodeHeight - maxDistance * rowSpacing) / 2;

	return Array.from(rows, ([distance, row]) => row.map((symbol, index) => {
		const column = row.length === 1 ? (columns - 1) / 2 : index * (columns - 1) / (row.length - 1);
		const columnCenter = (canvasWidth - paddedWidth) / 2 + (column + 0.5) * columnWidth;

		return {
			symbol,
			position: { x: columnCenter - nodeWidth / 2, y: top + distance * rowSpacing },
			width: nodeWidth,
			height: nodeHeight,
		};
	})).flat();
}
