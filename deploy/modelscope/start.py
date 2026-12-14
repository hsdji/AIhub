"""以 Streamable HTTP 方式暴露 ModelScope MCP，监听 0.0.0.0 供同网络容器访问。"""

from modelscope_mcp_server.server import create_mcp_server

if __name__ == "__main__":
    create_mcp_server().run(transport="http", host="0.0.0.0", port=8000)
