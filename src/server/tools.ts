import type { ChatCompletionTool } from "openai/resources/chat/completions";
import { XMLParser } from "fast-xml-parser";

export type ToolName = "duckduckgo_search" | "wikipedia" | "arxiv" | "pubmed";

export interface ToolMetadata {
  name: ToolName;
  langchainEquivalent: string;
  label: string;
  description: string;
  endpoint: string;
  requiresKey: boolean;
}

export interface ToolExecutionTrace {
  id: string;
  tool: string;
  arguments: Record<string, unknown>;
  status: "success" | "empty" | "error" | "skipped";
  durationMs: number;
  outputPreview: string;
  output: string;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
});

const REQUEST_HEADERS = {
  "User-Agent": "ResearchToolLoopAPI/1.0 (Academic & Web Search Tooling)",
  Accept: "application/json, application/xml, text/html;q=0.9",
};

export const TOOL_METADATA: ToolMetadata[] = [
  {
    name: "duckduckgo_search",
    langchainEquivalent: "DuckDuckGoSearchRun",
    label: "DuckDuckGo Search",
    description:
      "Search the live web for recent news, facts, general queries, and current events.",
    endpoint: "https://html.duckduckgo.com/html/",
    requiresKey: false,
  },
  {
    name: "wikipedia",
    langchainEquivalent: "WikipediaQueryRun",
    label: "Wikipedia",
    description:
      "Query Wikipedia encyclopedic articles for definitions, biographies, history, and background concepts.",
    endpoint: "https://en.wikipedia.org/w/api.php",
    requiresKey: false,
  },
  {
    name: "arxiv",
    langchainEquivalent: "ArxivQueryRun",
    label: "arXiv",
    description:
      "Search scientific preprints across physics, mathematics, computer science, and quantitative research.",
    endpoint: "https://export.arxiv.org/api/query",
    requiresKey: false,
  },
  {
    name: "pubmed",
    langchainEquivalent: "PubmedQueryRun",
    label: "PubMed",
    description:
      "Search peer-reviewed biomedical and life-sciences literature via NCBI E-utilities.",
    endpoint: "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/",
    requiresKey: false,
  },
];

export const TOOL_DEFINITIONS: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "duckduckgo_search",
      description:
        "A wrapper around DuckDuckGo Search. Useful for answering questions about current events, recent facts, or general web information. Input should be a search query.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The web search query string.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "wikipedia",
      description:
        "A wrapper around Wikipedia. Useful for answering general knowledge questions about people, places, organizations, concepts, historical events, and established facts. Input should be a search query.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The topic or entity to look up on Wikipedia.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "arxiv",
      description:
        "A wrapper around arXiv.org. Useful for finding academic papers, preprints, and research in physics, mathematics, computer science, AI, and quantitative biology. Input should be a search query.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The academic search query for arXiv.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "pubmed",
      description:
        "A wrapper around PubMed. Useful for answering questions about medicine, clinical trials, health, pharmacology, and biomedical science from peer-reviewed journals. Input should be a search query.",
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "The biomedical search query for PubMed.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
];

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val == null) return [];
  return Array.isArray(val) ? val : [val];
}

async function runDuckDuckGoSearch(query: string): Promise<string> {
  const results: string[] = [];

  // 1. Try DuckDuckGo HTML endpoint for live organic snippets
  try {
    const htmlUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const htmlRes = await fetch(htmlUrl, {
      headers: {
        ...REQUEST_HEADERS,
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (htmlRes.ok) {
      const html = await htmlRes.text();
      const snippetRegex =
        /<a[^>]*class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
      let match: RegExpExecArray | null;
      let count = 0;
      while ((match = snippetRegex.exec(html)) !== null && count < 5) {
        const rawHref = match[1] || "";
        const title = stripHtml(match[2] || "");
        const snippet = stripHtml(match[3] || "");
        let cleanUrl = rawHref;
        const uddgMatch = rawHref.match(/uddg=([^&]+)/);
        if (uddgMatch?.[1]) {
          try {
            cleanUrl = decodeURIComponent(uddgMatch[1]);
          } catch {
            cleanUrl = rawHref;
          }
        }
        if (title || snippet) {
          results.push(
            `${count + 1}. ${title}\n   ${snippet}${cleanUrl ? `\n   Source: ${cleanUrl}` : ""}`
          );
          count++;
        }
      }
    }
  } catch {
    // Fall back to Instant Answer API below
  }

  // 2. Fallback / supplement via DuckDuckGo Instant Answer JSON API
  if (results.length === 0) {
    const apiUrl = `https://api.duckduckgo.com/?q=${encodeURIComponent(
      query
    )}&format=json&no_html=1&skip_disambig=1`;
    const apiRes = await fetch(apiUrl, {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!apiRes.ok) {
      throw new Error(`DuckDuckGo request failed with status ${apiRes.status}`);
    }
    const data = (await apiRes.json()) as {
      AbstractText?: string;
      AbstractURL?: string;
      Heading?: string;
      Answer?: string;
      RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
    };

    if (data.Answer) {
      results.push(`Answer: ${data.Answer}`);
    }
    if (data.AbstractText) {
      results.push(
        `${data.Heading ? `${data.Heading}: ` : ""}${data.AbstractText}${
          data.AbstractURL ? ` (${data.AbstractURL})` : ""
        }`
      );
    }
    for (const topic of (data.RelatedTopics ?? []).slice(0, 4)) {
      if (topic.Text) {
        results.push(`- ${topic.Text}${topic.FirstURL ? ` (${topic.FirstURL})` : ""}`);
      }
    }
  }

  return results.length > 0 ? results.join("\n\n") : "No output found";
}

async function runWikipediaSearch(query: string): Promise<string> {
  const searchParams = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: query,
    srlimit: "3",
    format: "json",
    utf8: "1",
  });

  const searchRes = await fetch(
    `https://en.wikipedia.org/w/api.php?${searchParams.toString()}`,
    {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(8000),
    }
  );
  if (!searchRes.ok) {
    throw new Error(`Wikipedia search failed with status ${searchRes.status}`);
  }

  const searchData = (await searchRes.json()) as {
    query?: { search?: Array<{ pageid: number; title: string }> };
  };
  const hits = searchData.query?.search ?? [];
  if (hits.length === 0) {
    return "No good Wikipedia Search Result was found";
  }

  const pageIds = hits.map((h) => h.pageid).join("|");
  const extractParams = new URLSearchParams({
    action: "query",
    prop: "extracts",
    exintro: "1",
    explaintext: "1",
    exchars: "1200",
    pageids: pageIds,
    format: "json",
    utf8: "1",
  });

  const extractRes = await fetch(
    `https://en.wikipedia.org/w/api.php?${extractParams.toString()}`,
    {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(8000),
    }
  );
  if (!extractRes.ok) {
    throw new Error(`Wikipedia extract failed with status ${extractRes.status}`);
  }

  const extractData = (await extractRes.json()) as {
    query?: { pages?: Record<string, { title?: string; extract?: string }> };
  };

  const pages = extractData.query?.pages ?? {};
  const blocks: string[] = [];
  for (const hit of hits) {
    const page = pages[String(hit.pageid)];
    const summary = page?.extract?.trim();
    if (page?.title && summary) {
      blocks.push(`Page: ${page.title}\nSummary: ${summary}`);
    }
  }

  return blocks.length > 0 ? blocks.join("\n\n") : "No output found";
}

async function runArxivSearch(query: string): Promise<string> {
  const params = new URLSearchParams({
    search_query: `all:${query}`,
    start: "0",
    max_results: "3",
  });
  const res = await fetch(`https://export.arxiv.org/api/query?${params.toString()}`, {
    headers: REQUEST_HEADERS,
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) {
    throw new Error(`arXiv request failed with status ${res.status}`);
  }

  const xmlText = await res.text();
  const parsed = xmlParser.parse(xmlText) as {
    feed?: {
      entry?:
        | Array<{
            id?: string;
            published?: string;
            title?: string;
            summary?: string;
            author?: Array<{ name?: string }> | { name?: string };
          }>
        | {
            id?: string;
            published?: string;
            title?: string;
            summary?: string;
            author?: Array<{ name?: string }> | { name?: string };
          };
    };
  };

  const entries = asArray(parsed.feed?.entry);
  if (entries.length === 0) {
    return "No good Arxiv Result was found";
  }

  const formatted = entries.map((entry) => {
    const published = (entry.published ?? "").slice(0, 10);
    const title = String(entry.title ?? "").replace(/\s+/g, " ").trim();
    const authors = asArray(entry.author)
      .map((a) => a.name)
      .filter(Boolean)
      .join(", ");
    const summary = String(entry.summary ?? "").replace(/\s+/g, " ").trim();
    const link = entry.id ? `\nLink: ${entry.id}` : "";
    return `Published: ${published}\nTitle: ${title}\nAuthors: ${authors}\nSummary: ${summary}${link}`;
  });

  return formatted.join("\n\n");
}

async function runPubmedSearch(query: string): Promise<string> {
  const searchParams = new URLSearchParams({
    db: "pubmed",
    term: query,
    retmax: "3",
    retmode: "json",
    sort: "relevance",
  });

  const searchRes = await fetch(
    `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${searchParams.toString()}`,
    {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(9000),
    }
  );
  if (!searchRes.ok) {
    throw new Error(`PubMed search failed with status ${searchRes.status}`);
  }

  const searchJson = (await searchRes.json()) as {
    esearchresult?: { idlist?: string[] };
  };
  const ids = searchJson.esearchresult?.idlist ?? [];
  if (ids.length === 0) {
    return "No PubMed articles found";
  }

  const fetchParams = new URLSearchParams({
    db: "pubmed",
    id: ids.join(","),
    retmode: "xml",
  });
  const fetchRes = await fetch(
    `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?${fetchParams.toString()}`,
    {
      headers: REQUEST_HEADERS,
      signal: AbortSignal.timeout(10000),
    }
  );
  if (!fetchRes.ok) {
    throw new Error(`PubMed fetch failed with status ${fetchRes.status}`);
  }

  const xmlText = await fetchRes.text();
  const parsed = xmlParser.parse(xmlText) as {
    PubmedArticleSet?: {
      PubmedArticle?:
        | Array<{
            MedlineCitation?: {
              PMID?: string | number | { "#text"?: string | number };
              Article?: {
                ArticleTitle?: string | { "#text"?: string };
                Abstract?: {
                  AbstractText?:
                    | string
                    | { "#text"?: string; "@_Label"?: string }
                    | Array<string | { "#text"?: string; "@_Label"?: string }>;
                };
                Journal?: {
                  JournalIssue?: {
                    PubDate?: { Year?: string | number; MedlineDate?: string };
                  };
                };
              };
            };
          }>
        | {
            MedlineCitation?: {
              PMID?: string | number | { "#text"?: string | number };
              Article?: {
                ArticleTitle?: string | { "#text"?: string };
                Abstract?: {
                  AbstractText?:
                    | string
                    | { "#text"?: string; "@_Label"?: string }
                    | Array<string | { "#text"?: string; "@_Label"?: string }>;
                };
                Journal?: {
                  JournalIssue?: {
                    PubDate?: { Year?: string | number; MedlineDate?: string };
                  };
                };
              };
            };
          };
    };
  };

  const articles = asArray(parsed.PubmedArticleSet?.PubmedArticle);
  if (articles.length === 0) {
    return "No PubMed articles found";
  }

  const extractText = (val: unknown): string => {
    if (typeof val === "string" || typeof val === "number") return String(val);
    if (val && typeof val === "object" && "#text" in val) {
      return String((val as { "#text"?: unknown })["#text"] ?? "");
    }
    return "";
  };

  const blocks = articles.map((item) => {
    const citation = item.MedlineCitation;
    const pmid = extractText(citation?.PMID);
    const article = citation?.Article;
    const title = extractText(article?.ArticleTitle).trim();
    const pubDateObj = article?.Journal?.JournalIssue?.PubDate;
    const pubDate = pubDateObj?.Year ?? pubDateObj?.MedlineDate ?? "Unknown";
    const abstractNodes = asArray(article?.Abstract?.AbstractText);
    const abstractText = abstractNodes
      .map((node) => {
        if (typeof node === "string") return node;
        if (node && typeof node === "object") {
          const label = node["@_Label"] ? `${node["@_Label"]}: ` : "";
          return `${label}${node["#text"] ?? ""}`;
        }
        return "";
      })
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    return `Pub Date: ${pubDate}\nTitle: ${title}\nPMID: ${pmid}\nSummary: ${
      abstractText || "No abstract available."
    }`;
  });

  return blocks.join("\n\n");
}

const toolExecutors: Record<ToolName, (query: string) => Promise<string>> = {
  duckduckgo_search: runDuckDuckGoSearch,
  wikipedia: runWikipediaSearch,
  arxiv: runArxivSearch,
  pubmed: runPubmedSearch,
};

export function isSupportedTool(name: string): name is ToolName {
  return name in toolExecutors;
}

export async function invokeTool(
  toolCallId: string,
  name: string,
  rawArgs: string | Record<string, unknown>
): Promise<ToolExecutionTrace> {
  const started = Date.now();
  let parsedArgs: Record<string, unknown> = {};

  try {
    if (typeof rawArgs === "string") {
      parsedArgs = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
    } else if (rawArgs && typeof rawArgs === "object") {
      parsedArgs = rawArgs;
    }
  } catch {
    parsedArgs = {};
  }

  const query =
    typeof parsedArgs.query === "string"
      ? parsedArgs.query.trim()
      : typeof parsedArgs.input === "string"
      ? parsedArgs.input.trim()
      : "";

  if (!isSupportedTool(name) || !query) {
    const durationMs = Date.now() - started;
    const output = "No output found";
    return {
      id: toolCallId,
      tool: name,
      arguments: parsedArgs,
      status: "error",
      durationMs,
      outputPreview: output,
      output,
    };
  }

  try {
    const output = await toolExecutors[name](query);
    const durationMs = Date.now() - started;
    const isEmpty =
      !output ||
      output === "No output found" ||
      output.startsWith("No good ") ||
      output === "No PubMed articles found";

    return {
      id: toolCallId,
      tool: name,
      arguments: { query },
      status: isEmpty ? "empty" : "success",
      durationMs,
      outputPreview: output.length > 260 ? `${output.slice(0, 260)}...` : output,
      output,
    };
  } catch {
    const durationMs = Date.now() - started;
    const output = "No output found";
    return {
      id: toolCallId,
      tool: name,
      arguments: { query },
      status: "error",
      durationMs,
      outputPreview: output,
      output,
    };
  }
}
