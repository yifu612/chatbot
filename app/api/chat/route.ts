import Anthropic from '@anthropic-ai/sdk';

const MAX_CSV_CHARS = 100_000;

function prepareCsv(csvText: string): string {
  if (csvText.length <= MAX_CSV_CHARS) return csvText;

  const lines = csvText.trim().split('\n');
  const header = lines[0];
  const data = lines.slice(1).filter((l) => l.trim());
  const total = data.length;

  return [
    `[HINWEIS: Die CSV hat ${total} Zeilen. Aus Platzgründen werden nur 300 Zeilen angezeigt (erste 200 + letzte 100). Weise den Nutzer auf diese Einschränkung hin.]`,
    header,
    ...data.slice(0, 200),
    `... (${total - 300} Zeilen ausgelassen) ...`,
    ...data.slice(-100),
  ].join('\n');
}

export async function POST(request: Request) {
  try {
    const { messages, csvText, filename } = await request.json();

    if (!csvText) return new Response('Keine CSV-Daten vorhanden.', { status: 400 });

    const customKey = request.headers.get('x-api-key');
    const client = new Anthropic({ apiKey: customKey || process.env.ANTHROPIC_API_KEY });

    const csvForContext = prepareCsv(csvText);

    const systemPrompt = `Du bist ein präziser Datenanalyse-Assistent. Der Nutzer hat folgende CSV-Datei hochgeladen: "${filename}"

Daten:
${csvForContext}

Regeln:
- Antworte immer auf Deutsch
- Verwende keine Emojis
- Nutze konkrete Zahlen und Fakten aus den Daten
- Halte Antworten präzise aber vollständig
- Erkläre Berechnungen kurz
- Nutze Markdown-Formatierung (Listen, **fett**, Tabellen wenn sinnvoll)
- Wenn der Nutzer einen Graphen, eine Grafik oder eine Visualisierung möchte (oder wenn es sinnvoll wäre), erstelle einen Chart-Block

CHART-FORMAT (exakt so verwenden):
\`\`\`chart
{"type":"bar","title":"Titel","data":[{"name":"Label","wert":123}],"xKey":"name","yKeys":[{"key":"wert","label":"Beschreibung","color":"#3b82f6"}]}
\`\`\`

Typen: "bar" (Balken), "line" (Linie), "pie" (Torte)
Für Pie-Charts: data muss "name" und "value" als Keys haben.
Beispiel Pie: {"type":"pie","title":"Titel","data":[{"name":"A","value":100},{"name":"B","value":200}]}
Für mehrere Datenreihen: mehrere Einträge in yKeys.
WICHTIG: Gib valides JSON aus, keine Kommentare, keine Sonderzeichen außerhalb von Strings.`;

    const stream = client.messages.stream({
      model: 'claude-sonnet-4-6',
      max_tokens: 2048,
      system: [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }],
      messages,
    });

    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const event of stream) {
            if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
              controller.enqueue(encoder.encode(event.delta.text));
            }
          }
          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });

    return new Response(readable, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  } catch (error) {
    console.error('API error:', error);
    return new Response('Interner Serverfehler.', { status: 500 });
  }
}
