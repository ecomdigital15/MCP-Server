import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
const __dirname = dirname(fileURLToPath(import.meta.url));
const tableHtml = readFileSync(join(__dirname, "../public/table-widget.html"), "utf8");
const STATCAN_WDS_BASE = "https://www150.statcan.gc.ca/t1/wds/rest";
function createStatCanServer() {
    const server = new McpServer({ name: "statcan-agent", version: "1.0.0" });
    server.registerResource("table-widget", "ui://widget/table.html", {}, async () => ({
        contents: [
            {
                uri: "ui://widget/table.html",
                mimeType: "text/html+skybridge",
                text: tableHtml,
                _meta: { "openai/widgetPrefersBorder": true },
            },
        ],
    }));
    server.registerTool("fetch_statcan_data", {
        title: "Fetch StatCan data",
        description: "Use when the user wants Canadian statistics or open data from Statistics Canada. Fetches metadata (list of data cubes) or data from the StatCan Web Data Service.",
        inputSchema: {
            limit: z.number().optional().default(10),
        },
        _meta: {
            "openai/outputTemplate": "ui://widget/table.html",
            "openai/toolInvocation/invoking": "Fetching Statistics Canada data",
            "openai/toolInvocation/invoked": "Fetched StatCan data",
        },
    }, async (args) => {
        const limit = Math.min(Math.max(args?.limit ?? 10, 1), 50);
        try {
            const res = await fetch(`${STATCAN_WDS_BASE}/getAllCubesListLite`);
            if (!res.ok) {
                throw new Error(`StatCan API error: ${res.status} ${res.statusText}`);
            }
            const cubes = (await res.json());
            const columns = [
                "productId",
                "cansimId",
                "cubeTitleEn",
                "cubeStartDate",
                "cubeEndDate",
                "releaseTime",
            ];
            const rows = cubes.slice(0, limit).map((c) => ({
                productId: String(c.productId),
                cansimId: c.cansimId ?? "",
                cubeTitleEn: c.cubeTitleEn ?? "",
                cubeStartDate: c.cubeStartDate ?? "",
                cubeEndDate: c.cubeEndDate ?? "",
                releaseTime: c.releaseTime ?? "",
            }));
            return {
                content: [
                    {
                        type: "text",
                        text: `Fetched ${rows.length} data cubes from Statistics Canada.`,
                    },
                ],
                structuredContent: { rows, columns },
            };
        }
        catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            return {
                content: [{ type: "text", text: `Error: ${message}` }],
                structuredContent: {
                    rows: [],
                    columns: [],
                    error: message,
                },
            };
        }
    });
    return server;
}
const port = Number(process.env.PORT ?? 8787);
const MCP_PATH = "/mcp";
const httpServer = createServer(async (req, res) => {
    if (!req.url) {
        res.writeHead(400).end("Missing URL");
        return;
    }
    const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
    if (req.method === "OPTIONS" && url.pathname === MCP_PATH) {
        res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
            "Access-Control-Allow-Headers": "content-type, mcp-session-id",
            "Access-Control-Expose-Headers": "Mcp-Session-Id",
        });
        res.end();
        return;
    }
    if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "content-type": "text/plain" }).end("StatCan MCP server");
        return;
    }
    const MCP_METHODS = new Set(["POST", "GET", "DELETE"]);
    if (url.pathname === MCP_PATH && req.method && MCP_METHODS.has(req.method)) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
        const server = createStatCanServer();
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: undefined,
            enableJsonResponse: true,
        });
        res.on("close", () => {
            transport.close();
            server.close();
        });
        try {
            await server.connect(transport);
            await transport.handleRequest(req, res);
        }
        catch (error) {
            console.error("Error handling MCP request:", error);
            if (!res.headersSent)
                res.writeHead(500).end("Internal server error");
        }
        return;
    }
    res.writeHead(404).end("Not Found");
});
httpServer.listen(port, () => {
    console.log(`StatCan MCP server listening on http://localhost:${port}${MCP_PATH}`);
});
