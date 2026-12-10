export interface ImpactSymbol {
	id: string;
	name: string;
	distance: number;
}

export type ImpactRows = ReadonlyMap<number, readonly ImpactSymbol[]>;

interface CanvasSize {
	width: number;
	height: number;
}

const nodeHeight = 55;
const rowPadding = 24;
const minimumRowSpacing = 112;
const maximumRowSpacing = 142;

export function minimumCanvasHeight(maxDistance: number) {
	return 2 * rowPadding + nodeHeight + maxDistance * minimumRowSpacing;
}

export function layoutImpactSymbols(rows: ImpactRows, { width, height }: CanvasSize) {
	const maxDistance = Math.max(...rows.keys());
	const columns = Math.max(...Array.from(rows.values(), (row) => row.length));
	const paddedWidth = Math.min(width - 24, 710);
	const columnWidth = paddedWidth / columns;
	const nodeWidth = Math.min(columnWidth - 8, 190);
	const rowSpacing = Math.min((height - nodeHeight) / (maxDistance + 1), maximumRowSpacing);
	const top = (height - nodeHeight - maxDistance * rowSpacing) / 2;

	return Array.from(rows, ([distance, row]) => row.map((symbol, index) => {
		const column = row.length === 1 ? (columns - 1) / 2 : index * (columns - 1) / (row.length - 1);
		const columnCenter = (width - paddedWidth) / 2 + (column + 0.5) * columnWidth;

		return {
			symbol,
			position: { x: columnCenter - nodeWidth / 2, y: top + distance * rowSpacing },
			width: nodeWidth,
			height: nodeHeight,
		};
	})).flat();
}
