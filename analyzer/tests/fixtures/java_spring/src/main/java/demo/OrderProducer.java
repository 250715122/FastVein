package demo;

import org.springframework.stereotype.Service;

@Service
public class OrderProducer {

    private final FakeKafkaTemplate template;

    public OrderProducer(FakeKafkaTemplate template) {
        this.template = template;
    }

    public void submit(String payload) {
        template.send("orders", payload);
    }
}
