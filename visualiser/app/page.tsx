import { ProjectDashboard } from "../components/project-dashboard/ProjectDashboard";
import styles from "./page.module.css";

export default function Home() {
	return (
		<main className={styles.page}>
			<ProjectDashboard />
		</main>
	);
}
