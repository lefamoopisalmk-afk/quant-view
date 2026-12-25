# Order flow

Open **Indicators → Order flow** to add Volume Delta, Cumulative Volume Delta or Volume Footprint.

Volume Delta uses the exchange's taker-buy volume and total volume per candle. CVD accumulates that delta across the loaded candles and resets after missing data. These indicators show an unavailable message when the chart's feed does not provide taker volume.

The footprint requires a standard Binance spot candle or bar chart. It starts with up to 1,000 recent aggregate trades and continues collecting live trades while enabled. It retains up to 12,000 trades for the current session. Zoom in to see sell × buy quantities. Adjust price per row in the indicator settings, or leave it at zero for automatic sizing.

The footprint does not supply complete historical order-flow data and is unavailable during replay. Feed availability depends on Binance connectivity and regional access. The separate **Order book** panel displays live bids and asks.
