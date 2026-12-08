import asyncio
import websockets

async def main():
    uri = "ws://67.194.47.221:5005"

    try:
        async with websockets.connect(
            uri,
            open_timeout=5
        ) as websocket:
            print("Connected to MBot!")

    except Exception as e:
        print("Connection failed:", e)

asyncio.run(main())