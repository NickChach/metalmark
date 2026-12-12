import { connection } from "next/server";
import styles from "./page.module.css";
import { sampleReport } from "../report-model/sample-report";
import { loadRepositoryReport } from "../report-model/load-repository-report";
import { ReportHeader } from "../components/report-header/ReportHeader";
import { VisualiserWorkspace } from "../components/visualiser-workspace/VisualiserWorkspace";

export default async function Home() {
	await connection();
	const project = process.env.METALMARK_PROJECT;
	const report = project ? await loadRepositoryReport(project).catch(error => {
		console.error(error instanceof Error ? error.message : error);
		return undefined;
	}) : sampleReport;

	if (!report) {
		return (
			<main className={styles.page}>
				<ReportHeader repository="Local repository" comparison="HEAD → Working tree" />
				<p className={styles.message} role="alert">
					Metalmark could not analyse this project. Check METALMARK_PROJECT and the server output.
				</p>
			</main>
		);
	}

	return (
		<main className={styles.page}>
			<ReportHeader repository={report.repository} comparison={report.comparison} reportLabel={project ? undefined : "Sample report"} />
			{"changes" in report && !report.changes.length
				? <p className={styles.message}>No changed declarations in this project.</p>
				: <VisualiserWorkspace report={report} initialSymbolId={project ? undefined : "checkout"} />}
		</main>
	);
}
