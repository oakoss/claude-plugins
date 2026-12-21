export const approvalLifetime: number;

export type ApprovalDisplay = Readonly<{
  question: string;
  action: string;
  repository: string;
  target: string;
  base: string;
  head: string;
  tree: string;
  passId: string;
  payload: string;
  session: string;
  turn: string;
  call: string;
  path: 'shell' | 'mcp';
}>;

export function approvalChannel(): {
  request(scope: object): { display: ApprovalDisplay; confirm(): object | null } | null;
  consume(scope: object, proof: unknown): boolean;
  cancel(): void;
};
