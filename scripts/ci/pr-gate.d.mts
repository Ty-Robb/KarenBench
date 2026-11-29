export interface PrFileEntry {
  filename: string;
  changes?: number;
  additions?: number;
  deletions?: number;
}

export interface EvaluatePrInput {
  author: string;
  authorAssociation?: string;
  body?: string;
  files?: Array<string | PrFileEntry>;
  vouchedHandles?: Set<string>;
}

export interface EvaluatePrResult {
  ok: boolean;
  isMaintainer: boolean;
  isVouched: boolean;
  codeLinesChanged: number;
  categories: string[];
  errors: string[];
  warnings: string[];
}

export function parseVouchedHandles(rawText: string): Set<string>;
export function hasValidHumanSummary(body: string): boolean;
export function hasObservedNotRunSection(body: string): boolean;
export function hasLinkedIssue(body: string): boolean;
export function evaluatePullRequest(input: EvaluatePrInput): EvaluatePrResult;
export function formatGateReport(result: EvaluatePrResult): string;
