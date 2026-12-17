export interface AnalyseDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Chosen already when the dialog is opened from a project or a repository. */
  projectId?: string;
  repositoryId?: string;
}

/** Live only. Picks an open pull request or a local branch, and starts its analysis. */
export function AnalyseDialog(_props: AnalyseDialogProps) {
  return null;
}
