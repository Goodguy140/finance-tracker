/**
 * The command that adds the AI connector to Claude Code with a personal access token in its
 * header. Shown once, with the token, by Settings → Developer and the phone app.
 */
export function claudeCodeCommand(connectorUrl: string, token: string): string {
  return `claude mcp add --transport http finance ${connectorUrl} --header "Authorization: Bearer ${token}"`;
}
