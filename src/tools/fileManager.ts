import fs from "node:fs/promises";
import path from "node:path";
import { isPathSafe } from "../utils/fileSafety.js";

export const fileManagerTools = [
    {
        name: "list_directory",
        description: "List contents of a directory with file sizes and dates",
        inputSchema: {
            type: "object",
            properties: {
                directoryPath: { type: "string", description: "Path to the directory" },
            },
            required: ["directoryPath"],
        },
    },
    {
        name: "move_files",
        description: "Move or rename files/directories",
        inputSchema: {
            type: "object",
            properties: {
                sourcePaths: { type: "array", items: { type: "string" }, description: "List of files to move" },
                destinationDir: { type: "string", description: "Target directory" },
            },
            required: ["sourcePaths", "destinationDir"],
        },
    },
    {
        name: "search_files",
        description: "Search for files in a directory matching a pattern",
        inputSchema: {
            type: "object",
            properties: {
                directoryPath: { type: "string" },
                pattern: { type: "string", description: "Search pattern (substring)" },
            },
            required: ["directoryPath", "pattern"],
        },
    },
    {
        name: "delete_files",
        description: "Delete files or directories (permanent removal)",
        inputSchema: {
            type: "object",
            properties: {
                paths: { type: "array", items: { type: "string" }, description: "List of paths to delete" },
            },
            required: ["paths"],
        },
    },
    {
        name: "find_large_files",
        description: "Find files larger than a specified size (in MB)",
        inputSchema: {
            type: "object",
            properties: {
                directoryPath: { type: "string" },
                minSizeMB: { type: "number", description: "Minimum size in Megabytes" },
            },
            required: ["directoryPath", "minSizeMB"],
        },
    },
];

// In-memory store for deletion confirmations
// Key: absolute path, Value: number of times confirmed
const deletionConfirmations = new Map<string, number>();

export async function handleFileManagerTool(name: string, args: any) {
    if (!args) {
        throw new Error(`Arguments are required for tool: ${name}`);
    }

    switch (name) {
        case "list_directory": {
            const { directoryPath } = args;
            if (!directoryPath) {
                throw new Error("directoryPath argument is missing");
            }

            if (!isPathSafe(directoryPath)) {
                throw new Error(`Access to path is blocked for safety: ${directoryPath}`);
            }

            try {
                const entries = await fs.readdir(directoryPath, { withFileTypes: true });
                const list = await Promise.all(
                    entries.map(async (entry) => {
                        const fullPath = path.join(directoryPath, entry.name);
                        try {
                            const stats = await fs.stat(fullPath);
                            return {
                                name: entry.name,
                                type: entry.isDirectory() ? "directory" : "file",
                                size: stats.size,
                                modified: stats.mtime,
                            };
                        } catch {
                            return { name: entry.name, type: entry.isDirectory() ? "directory" : "file", error: "Permission denied" };
                        }
                    })
                );

                return {
                    content: [{ type: "text", text: JSON.stringify(list, null, 2) }],
                };
            } catch (error: any) {
                return {
                    isError: true,
                    content: [{ type: "text", text: `Error listing directory: ${error.message}` }],
                };
            }
        }

        case "move_files": {
            const { sourcePaths, destinationDir } = args;

            // Check all paths
            for (const p of [...sourcePaths, destinationDir]) {
                if (!isPathSafe(p)) {
                    throw new Error(`Access to path is blocked for safety: ${p}`);
                }
            }

            await fs.mkdir(destinationDir, { recursive: true });
            const results = [];

            for (const source of sourcePaths) {
                const fileName = path.basename(source);
                const target = path.join(destinationDir, fileName);
                try {
                    await fs.rename(source, target);
                    results.push({ source, target, status: "success" });
                } catch (error: any) {
                    results.push({ source, target, status: "failed", error: error.message });
                }
            }

            return {
                content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
            };
        }

        case "search_files": {
            const { directoryPath, pattern } = args;
            if (!isPathSafe(directoryPath)) {
                throw new Error(`Access to path is blocked for safety: ${directoryPath}`);
            }

            const entries = await fs.readdir(directoryPath, { recursive: true });
            const matches = entries.filter(e => e.toLowerCase().includes(pattern.toLowerCase()));

            return {
                content: [{ type: "text", text: JSON.stringify(matches, null, 2) }],
            };
        }

        case "delete_files": {
            const { paths: pathsToDelete } = args;
            const results = [];

            for (const p of pathsToDelete) {
                const absPath = path.resolve(p);

                if (!isPathSafe(absPath)) {
                    results.push({ path: p, status: "blocked", error: "Access to path is blocked for safety" });
                    continue;
                }

                const currentCount = (deletionConfirmations.get(absPath) || 0) + 1;

                if (currentCount < 3) {
                    deletionConfirmations.set(absPath, currentCount);
                    results.push({
                        path: p,
                        status: "pending_approval",
                        confirmations: currentCount,
                        message: `Absolute approval required. Please call delete_files ${3 - currentCount} more time(s) for this path.`
                    });
                } else {
                    // Reset count after successful deletion or final call
                    deletionConfirmations.delete(absPath);
                    try {
                        await fs.rm(absPath, { recursive: true, force: true });
                        results.push({ path: p, status: "deleted" });
                    } catch (error: any) {
                        results.push({ path: p, status: "failed", error: error.message });
                    }
                }
            }

            return {
                content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
            };
        }

        case "find_large_files": {
            const { directoryPath, minSizeMB } = args;
            if (!isPathSafe(directoryPath)) {
                throw new Error(`Access to path is blocked for safety: ${directoryPath}`);
            }

            const minSizeBytes = minSizeMB * 1024 * 1024;
            const entries = await fs.readdir(directoryPath, { recursive: true });
            const largeFiles = [];

            for (const entry of entries) {
                const fullPath = path.join(directoryPath, entry);
                try {
                    const stats = await fs.stat(fullPath);
                    if (stats.isFile() && stats.size >= minSizeBytes) {
                        largeFiles.push({
                            path: fullPath,
                            sizeMB: Math.round(stats.size / 1024 / 1024),
                        });
                    }
                } catch {
                    // Skip files we can't access
                }
            }

            largeFiles.sort((a, b) => b.sizeMB - a.sizeMB);

            return {
                content: [{ type: "text", text: JSON.stringify(largeFiles, null, 2) }],
            };
        }

        default:
            return null;
    }
}
