export function createVisibleConnection(connect: () => { close(): void }) {
	let connection: { close(): void } | undefined;
	return {
		setVisible(visible: boolean) {
			if (visible && !connection) connection = connect();
			else if (!visible && connection) {
				connection.close();
				connection = undefined;
			}
		},
		stop() { connection?.close(); connection = undefined; }
	};
}
