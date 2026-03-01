export type AIMode = "rewrite" | "chat" | "analyze_project";

export interface AIRequest {
  mode: AIMode;
  input: string;
  data?: any;
}