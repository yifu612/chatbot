import Anthropic from '@anthropic-ai/sdk';

export async function POST(request: Request) {
  try {
    const { userMessage, filename } = await request.json();
    const customKey = request.headers.get('x-api-key');
    const client = new Anthropic({ apiKey: customKey || process.env.ANTHROPIC_API_KEY });

    const context = [
      filename && `Datei: ${filename}`,
      `Anfrage: ${userMessage}`,
    ].filter(Boolean).join('\n');

    const response = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 20,
      messages: [{
        role: 'user',
        content: `Erstelle einen kurzen Gesprächstitel auf Deutsch (max. 4 Wörter, kein Punkt, keine Anführungszeichen) für:\n${context}`,
      }],
    });

    const title = response.content[0].type === 'text'
      ? response.content[0].text.trim().replace(/^["']|["']$/g, '')
      : 'Gespräch';

    return new Response(JSON.stringify({ title }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {
    return new Response(JSON.stringify({ title: 'Gespräch' }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }
}
