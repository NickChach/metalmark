import type { Metadata } from "next";
import { M_PLUS_U } from "next/font/google";
import "./globals.css";

const mPlusU = M_PLUS_U({
	weight: ["300", "400", "700"],
	subsets: ["latin"],
});

export const metadata: Metadata = {
	title: "Metalmark",
	description: "Metalmark's visualiser",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
	return (
		<html lang="en" data-scroll-behavior="smooth" className={mPlusU.className}>
			<body>{children}</body>
		</html>
	);
}
