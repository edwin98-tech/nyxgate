export interface SonarIssue {
	key: string;
	severity: string;
	type: string;
	component: string;
	line?: number;
	message: string;
}

export interface QualityGateResult {
	status: "OK" | "ERROR" | "WARN" | "NONE";
	conditions: Array<{
		metricKey: string;
		status: string;
		actualValue?: string;
	}>;
}

export interface TriageResult {
	autoFixable: SonarIssue[];
	heldSecurity: SonarIssue[];
}

interface SonarIssuesApiResponse {
	issues?: SonarIssue[];
}

interface SonarQualityGateApiResponse {
	projectStatus?: {
		status?: QualityGateResult["status"];
		conditions?: QualityGateResult["conditions"];
	};
}

function buildAuthHeaders(token: string): Record<string, string> {
	if (!token) {
		return {};
	}
	return {
		Authorization: `Basic ${Buffer.from(`${token}:`).toString("base64")}`,
	};
}

export function triageSonarIssues(issues: SonarIssue[]): TriageResult {
	const autoFixable: SonarIssue[] = [];
	const heldSecurity: SonarIssue[] = [];

	for (const issue of issues) {
		if (issue.type === "VULNERABILITY" || issue.type === "SECURITY_HOTSPOT") {
			heldSecurity.push(issue);
		} else if (issue.type === "BUG" || issue.type === "CODE_SMELL") {
			autoFixable.push(issue);
		}
	}

	return { autoFixable, heldSecurity };
}

export async function fetchOpenIssues(projectKey: string, token: string): Promise<SonarIssue[]> {
	const encodedComponentKeys = encodeURIComponent(projectKey);
	const response = await fetch(
		`https://sonarcloud.io/api/issues/search?componentKeys=${encodedComponentKeys}&resolved=false&ps=100`,
		{
			method: "GET",
			headers: buildAuthHeaders(token),
		}
	);

	if (!response.ok) {
		throw new Error(`Failed to fetch Sonar issues: ${response.status} ${response.statusText}`);
	}

	const data = (await response.json()) as SonarIssuesApiResponse;
	return data.issues ?? [];
}

export async function fetchPullRequestQualityGate(
	projectKey: string,
	prNumber: number,
	token: string
): Promise<QualityGateResult> {
	const encodedProjectKey = encodeURIComponent(projectKey);
	const response = await fetch(
		`https://sonarcloud.io/api/qualitygates/project_status?projectKey=${encodedProjectKey}&pullRequest=${prNumber}`,
		{
			method: "GET",
			headers: buildAuthHeaders(token),
		}
	);

	if (!response.ok) {
		throw new Error(
			`Failed to fetch PR quality gate: ${response.status} ${response.statusText}`
		);
	}

	const data = (await response.json()) as SonarQualityGateApiResponse;
	return {
		status: data.projectStatus?.status ?? "NONE",
		conditions: data.projectStatus?.conditions ?? [],
	};
}
