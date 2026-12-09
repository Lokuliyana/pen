export function gameRequests(socket) {
  let sequence = 0;

  return (event, payload, timeout, done) => {
    const connection = socket.id;
    const data = {...payload, request: ++sequence};

    function send(retry) {
      socket.timeout(timeout).emit(event, data, (error, response) => {
        const canRetry = connection ? socket.connected && socket.id === connection : socket.active;
        if (error && retry && canRetry) send(false);
        else done(error, response);
      });
    }

    send(true);
  };
}
