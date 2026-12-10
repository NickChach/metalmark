import styles from "./page.module.css";
import { sampleReport } from "./sample-report";
import { ReportHeader } from "../components/report-header/ReportHeader";
import { VisualiserWorkspace } from "../components/visualiser-workspace/VisualiserWorkspace";

export default function Home() {
	return (
		<main className={styles.page}>
			<ReportHeader repository={sampleReport.repository} comparison={sampleReport.comparison} reportLabel="Sample report" />
			<VisualiserWorkspace report={sampleReport} initialSymbolId="checkout" />
		</main>
	);
}
