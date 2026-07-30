package demo;

import org.springframework.context.event.EventListener;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Service;

@Service
public class AuditService {

    @EventListener
    public void onUserCreated(UserCreated event) {
        System.out.println("audit " + event.name);
    }

    @KafkaListener(topics = "orders")
    public void onOrder(String payload) {
        System.out.println("order " + payload);
    }
}
