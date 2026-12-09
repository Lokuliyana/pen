export function gameRequests(socket) {
  let sequence = 0;

  return (event, payload, timeout, done) => {
    const connection = socket.id;
    const data = {...payload, request: ++sequence};

    function send(retry) {
      socket.timeout(timeout).emit(event, data, (error, response) => {
        if (error && retry && socket.connected && socket.id === connection) send(false);
        else done(error, response);
      });
    }

    send(true);
  };
}
